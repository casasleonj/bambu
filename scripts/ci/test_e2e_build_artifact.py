"""Offline adversarial checks for the CI-only artifact."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest import mock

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

    def test_artifact_lookup_binds_to_recorded_producer_attempt(self):
        env = {"GITHUB_SHA": "a" * 40, "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "1"}
        original = f"e2e-shared-123-1-{'a' * 40}"
        self.assertEqual(pkg.artifact_name(env, "1"), original)
        retry_env = env | {"GITHUB_RUN_ATTEMPT": "2"}
        self.assertEqual(pkg.artifact_name(retry_env, "1"), original)
        self.assertEqual(pkg.artifact_name(retry_env, "2"), f"e2e-shared-123-2-{'a' * 40}")

    def test_artifact_lookup_refuses_no_producer_or_invalid_attempt(self):
        env = {"GITHUB_SHA": "a" * 40, "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "2"}
        for invalid in (None, "", "0", "01", " 1", "1\n", "١", "x", "1" * 11):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "identity"):
                pkg.artifact_name(env, invalid)
        with self.assertRaisesRegex(ValueError, "newer"):
            pkg.artifact_name(env, "3")
        for patch in ({"GITHUB_RUN_ID": "0"}, {"GITHUB_SHA": "z" * 40}, {"GITHUB_RUN_ATTEMPT": "0"}):
            with self.subTest(patch=patch), self.assertRaisesRegex(ValueError, "invalid"):
                pkg.artifact_name(env | patch, "1")

    def test_selective_retry_restores_original_producer_but_never_a_different_run(self):
        candidate = "a" * 40
        env = {
            "GITHUB_SHA": candidate,
            "GITHUB_RUN_ID": "123",
            "GITHUB_RUN_ATTEMPT": "1",
            "GITHUB_REPOSITORY": "example/synthetic",
            "GITHUB_WORKFLOW_REF": "example/synthetic/.github/workflows/ci.yml@refs/heads/test",
            "ImageOS": "ubuntu24",
        }
        lock = b"synthetic lock"
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(pkg.Path, "read_bytes", return_value=lock), \
                mock.patch.object(pkg.subprocess, "check_output", side_effect=[candidate, "v22.23.0", lock]):
            producer = pkg.identity("1")
        pkg.pack(self.build, self.artifact, producer)

        def consumer(run_id, producer_attempt, **changes):
            runner_env = env | {"GITHUB_RUN_ATTEMPT": "2", "GITHUB_RUN_ID": run_id} | changes
            with mock.patch.dict(os.environ, runner_env, clear=True), \
                    mock.patch.object(pkg.Path, "read_bytes", return_value=lock), \
                    mock.patch.object(pkg.subprocess, "check_output", side_effect=[candidate, "v22.23.0", lock]):
                return pkg.identity(producer_attempt)

        for incompatible in (consumer("999", "1"), consumer("123", "2"),
                             consumer("123", "1", NEXT_PUBLIC_PEDIDOS_V2="true")):
            with self.assertRaisesRegex(ValueError, "identity"):
                pkg.unpack(self.artifact, self.restored, incompatible)
            self.assertFalse(self.restored.exists())
        pkg.unpack(self.artifact, self.restored, consumer("123", "1"))
        self.assertTrue((self.restored / "server.js").is_file())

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

    def favicon_fixture(self, route="/favicon.ico", source="/favicon.ico"):
        headers = {
            "content-type": "image/x-icon",
            "cache-control": "public, max-age=0, must-revalidate",
            "x-next-cache-tags": "_N_T_/layout,_N_T_/favicon.ico/layout,_N_T_/favicon.ico/route,_N_T_/favicon.ico",
        }
        (self.build / ".next/prerender-manifest.json").write_text(json.dumps({
            "routes": {route: {"srcRoute": source, "dataRoute": None,
                              "initialRevalidateSeconds": False, "initialHeaders": headers}},
            "dynamicRoutes": {},
        }))
        app = self.build / ".next/server/app"
        app.mkdir(parents=True)
        (app / "favicon.ico.body").write_bytes(b"fixture")
        (app / "favicon.ico.meta").write_text(json.dumps({"status": 200, "headers": headers}))
        return app

    def test_tracked_favicon_round_trip(self):
        self.favicon_fixture()
        with mock.patch.object(pkg.subprocess, "check_output", return_value=b"fixture") as git:
            self.pack()
            pkg.unpack(self.artifact, self.restored, self.identity)
        self.assertEqual(git.call_count, 2)
        git.assert_called_with(["git", "show", "HEAD:src/app/favicon.ico"])

    def test_favicon_with_same_length_different_bytes_is_rejected(self):
        app = self.favicon_fixture()
        (app / "favicon.ico.body").write_bytes(b"changed")
        with mock.patch.object(pkg.subprocess, "check_output", return_value=b"fixture"):
            with self.assertRaisesRegex(ValueError, "does not match"):
                self.pack()

    def test_favicon_alias_and_wrong_source_are_not_allowed(self):
        self.favicon_fixture(route="/favicon.ico?x", source="/favicon.ico")
        with self.assertRaisesRegex(ValueError, "prerendered"):
            self.pack()
        manifest = self.build / ".next/prerender-manifest.json"
        payload = json.loads(manifest.read_text())
        route = payload["routes"].pop("/favicon.ico?x")
        route["srcRoute"] = "/api/private"
        payload["routes"]["/favicon.ico"] = route
        manifest.write_text(json.dumps(payload))
        with self.assertRaisesRegex(ValueError, "favicon route metadata"):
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

    def alias_fixture(self, symlinks=True):
        chunks = self.build / ".next/server/chunks"
        chunks.mkdir(parents=True)
        (chunks / "external.js").write_text("\n".join(
            f"require({json.dumps(name)});" for name in pkg.TURBOPACK_ALIASES
        ))
        links = {}
        for name, package in pkg.TURBOPACK_ALIASES.items():
            target = self.build / "node_modules" / package
            target.mkdir(parents=True)
            (target / "package.json").write_text("{}")
            if symlinks:
                alias = self.build / pkg.ALIAS_ROOT / name
                alias.parent.mkdir(parents=True, exist_ok=True)
                alias.symlink_to(os.path.relpath(target, alias.parent))
                links[name] = alias
        return links

    def test_aliases_round_trip_without_a_single_tar_link(self):
        links = self.alias_fixture()
        self.pack()
        with tarfile.open(self.artifact / pkg.ARCHIVE) as arc:
            self.assertTrue(all(m.isfile() or m.isdir() for m in arc))
            self.assertFalse(any(m.name.startswith(".next/node_modules") for m in arc))
        pkg.unpack(self.artifact, self.restored, self.identity)
        for name, source in links.items():
            link = self.restored / pkg.ALIAS_ROOT / name
            self.assertTrue(link.is_symlink())
            self.assertEqual(os.readlink(link), os.readlink(source))
            self.assertEqual(link.resolve(), self.restored / "node_modules" / pkg.TURBOPACK_ALIASES[name])

    def test_absolute_traversal_or_wrong_scope_is_not_an_alias(self):
        links = self.alias_fixture()
        name = "@prisma/client-2c3a283f134fdcb6"
        for dest in ["/tmp", "../../../../tmp", "../../../node_modules/@react-pdf/renderer"]:
            with self.subTest(dest=dest):
                links[name].unlink()
                links[name].symlink_to(dest)
                with self.assertRaisesRegex(ValueError, "exact internal"):
                    self.pack()

    def test_alias_targets_must_exist_and_cannot_be_symlink_scopes(self):
        self.alias_fixture()
        target = self.build / "node_modules/@prisma/client"
        (target / "package.json").unlink()
        target.rmdir()
        with self.assertRaisesRegex(ValueError, "missing"):
            self.pack()
        target.symlink_to(self.build / "node_modules/@react-pdf/renderer", target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "symbolic"):
            self.pack()

    def test_new_external_alias_or_injected_layout_config_is_not_allowed(self):
        self.alias_fixture()
        foreign = self.build / pkg.ALIAS_ROOT / "new-package-cafebabecafebabe"
        foreign.symlink_to("../../node_modules/pino")
        with self.assertRaisesRegex(ValueError, "unknown"):
            self.pack()
        foreign.unlink()
        (self.build / pkg.ALIAS_ROOT / ".npmrc").write_text("bad fixture")
        with self.assertRaisesRegex(ValueError, "unknown"):
            self.pack()

    def test_mismatched_alias_manifest_is_rejected_by_consumer(self):
        self.alias_fixture()
        self.pack()
        manifest = self.artifact / pkg.MANIFEST
        for names in [[], ["@unapproved/client"], sorted(pkg.TURBOPACK_ALIASES) * 2]:
            with self.subTest(names=names):
                doc = json.loads(manifest.read_text())
                doc["aliases"] = names
                manifest.write_text(json.dumps(doc))
                with self.assertRaisesRegex(ValueError, "alias"):
                    pkg.unpack(self.artifact, self.restored, self.identity)
                self.assertFalse(self.restored.exists())

    def test_consumer_rejects_missing_package_even_with_updated_checksum(self):
        self.alias_fixture()
        self.pack()
        archive = self.artifact / pkg.ARCHIVE
        old_archive = self.root / "with-packages.tar.gz"
        archive.rename(old_archive)
        removed = "node_modules/@prisma/client"
        with tarfile.open(old_archive, "r:gz") as src, tarfile.open(
            archive, "w:gz", format=tarfile.GNU_FORMAT
        ) as dst:
            for member in src:
                if member.name == removed or member.name.startswith(removed + "/"):
                    continue
                dst.addfile(member, src.extractfile(member) if member.isfile() else None)
        mf = self.artifact / pkg.MANIFEST
        manifest = json.loads(mf.read_text())
        manifest["archive_sha256"] = pkg.archive_sha(archive)
        mf.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "missing"):
            pkg.unpack(self.artifact, self.restored, self.identity)
        self.assertFalse(self.restored.exists())

    def test_missing_compiled_aliases_do_not_create_a_broken_archive(self):
        self.alias_fixture(symlinks=False)
        with self.assertRaisesRegex(ValueError, "references"):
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
                    "aliases": [],
                }))
                with self.assertRaises(ValueError):
                    pkg.unpack(self.artifact, self.restored, self.identity)
                self.assertFalse(self.restored.exists())
        self.assertFalse((self.root / "escape").exists())


if __name__ == "__main__":
    unittest.main()
