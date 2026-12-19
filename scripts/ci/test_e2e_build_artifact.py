"""Offline adversarial checks for the CI-only artifact."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location(
    "build_artifact", Path(__file__).with_name("e2e-build-artifact.py")
)
pkg = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pkg)


class ArtifactTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.build = self.root / "build"
        self.artifact = self.root / "artifact"
        self.restored = self.root / "restored"
        self.identity = {
            "sha": "a" * 40, "run_id": "123", "attempt": "1", "node": "v22.23.0",
            "architecture": "x86_64", "runner_image": "ubuntu24",
            "lock_sha256": "b" * 64, "build_env": {"NEXT_PUBLIC_PEDIDOS_V2": ""},
        }
        for name in ("public", "node_modules", ".next/static"):
            (self.build / name).mkdir(parents=True)
        for name, val in (
            ("server.js", "test"),
            ("package.json", "{}"),
            (".next/BUILD_ID", "test-id"),
            (".next/prerender-manifest.json", '{"routes":{},"dynamicRoutes":{}}'),
            ("public/about.txt", "static"),
            (".next/static/" + "a" * 160 + ".js", "large name"),
        ):
            (self.build / name).write_text(val)

    def pack(self):
        pkg.pack(self.build, self.artifact, self.identity)

    def test_roundtrip(self):
        self.pack()
        pkg.unpack(self.artifact, self.restored, self.identity)
        expected = {p.relative_to(self.build): p.read_bytes() for p in self.build.rglob("*") if p.is_file()}
        actual = {p.relative_to(self.restored): p.read_bytes() for p in self.restored.rglob("*") if p.is_file()}
        self.assertEqual(actual, expected)

    def test_identity_mismatch_is_fail_closed(self):
        self.pack()
        for key, val in (
            ("attempt", "2"), ("sha", "z" * 40), ("run_id", "999"), ("node", "v22.0.0"),
            ("architecture", "aarch64"), ("runner_image", "ubuntu26"), ("lock_sha256", "c" * 64),
            ("build_env", {"NEXT_PUBLIC_PEDIDOS_V2": "true"}),
        ):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "identity"):
                pkg.unpack(self.artifact, self.restored, self.identity | {key: val})
            self.assertFalse(self.restored.exists())

    def test_corruption_is_fail_closed(self):
        self.pack()
        with (self.artifact / pkg.ARCHIVE).open("ab") as f:
            f.write(b"corruption")
        with self.assertRaisesRegex(ValueError, "checksum"):
            pkg.unpack(self.artifact, self.restored, self.identity)
        self.assertFalse(self.restored.exists())

    def test_dotenv_and_credential_marker_fail_before_upload(self):
        (self.build / "node_modules/.env.production").write_text("SYNTHETIC=present")
        with self.assertRaisesRegex(ValueError, "forbidden"):
            self.pack()
        (self.build / "node_modules/.env.production").unlink()
        self.artifact = self.root / "other"
        (self.build / "public/bad.json").write_text("bambu-build-only-auth-not-a-deployment-secret")
        with self.assertRaisesRegex(ValueError, "credential"):
            self.pack()

    def test_unsafe_prerender_does_not_pass(self):
        (self.build / ".next/prerender-manifest.json").write_text(
            '{"routes":{"/clientes":{}},"dynamicRoutes":{}}'
        )
        with self.assertRaisesRegex(ValueError, "prerendered"):
            self.pack()

    def test_private_framework_fixture_keys_stay_out_of_public_assets(self):
        original = "b" * 64
        (self.build / ".next/prerender-manifest.json").write_text(json.dumps({
            "routes": {"/serwist/sw.js": {}}, "dynamicRoutes": {"/serwist/[path]": {}},
            "preview": {"previewModeId": "a" * 32, "previewModeSigningKey": original,
                        "previewModeEncryptionKey": "c" * 64},
        }))
        self.pack()
        pkg.unpack(self.artifact, self.restored, self.identity)
        (self.build / "public/leak.txt").write_text(original)
        self.artifact = self.root / "leak"
        with self.assertRaisesRegex(ValueError, "credential"):
            self.pack()

    def test_pem_begin_marker_only_rejects_key_material(self):
        (self.build / "public/doc.txt").write_bytes(
            b"Documentation mentions -----BEGIN PRIVATE KEY----- without key material"
        )
        self.pack()
        (self.build / "public/doc.txt").write_bytes(
            b"-----BEGIN PRIVATE KEY-----\n" + b"SYNTHETICBASE64FIXTURE"
        )
        self.artifact = self.root / "key"
        with self.assertRaisesRegex(ValueError, "credential"):
            self.pack()

    def test_rejects_producer_symlinks(self):
        (self.build / "public/link").symlink_to("/tmp")
        with self.assertRaisesRegex(ValueError, "symbolic"):
            self.pack()

    def test_corrupt_layout_rejected_even_with_matching_checksum(self):
        for name, kind in (
            ("public/../escape", tarfile.REGTYPE), ("/absolute", tarfile.REGTYPE),
            ("public/l", tarfile.SYMTYPE), ("public/h", tarfile.LNKTYPE),
            ("public/d", tarfile.CHRTYPE), (".next/cache/config.json", tarfile.REGTYPE),
            ("node_modules/pkg/.npmrc", tarfile.REGTYPE),
        ):
            with self.subTest(name=name):
                self.artifact.mkdir(exist_ok=True)
                archive = self.artifact / pkg.ARCHIVE
                with tarfile.open(archive, "w:gz") as tf:
                    info = tarfile.TarInfo(name)
                    info.type = kind
                    tf.addfile(info, io.BytesIO(b""))
                (self.artifact / pkg.MANIFEST).write_text(json.dumps({
                    "identity": self.identity,
                    "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                }))
                with self.assertRaises(ValueError):
                    pkg.unpack(self.artifact, self.restored, self.identity)
                self.assertFalse(self.restored.exists())
        self.assertFalse((self.root / "escape").exists())


if __name__ == "__main__":
    unittest.main()
