-- #1203: los 9 cobros del 10 y 11 de diciembre de 2026 que pagaron el pedido del día aunque el cliente debía uno
-- más antiguo. Reparto calculado como lo haría el arreglo (lo más antiguo primero) con los datos leídos el
-- 12-dic-2026; `aplicar.sql` se detiene sin escribir nada si cualquiera de estos valores cambió.
-- Se ejecuta TODO en una sola transacción:  BEGIN; <este archivo>; <aplicar.sql>; COMMIT;
-- (No incluye los 3 cobros de Antonio del 10-dic: vienen de «Cobrar fiado» y ya se repartieron por antigüedad.)

CREATE TEMP TABLE plan_1203 (caso int, pago_id text, cliente_id text, pedido_dia_id text, monto_pago numeric,
  orden int, pedido_viejo_id text, saldo_viejo numeric, monto numeric) ON COMMIT DROP;
CREATE TEMP TABLE param_1203 (autorizado_por text, motivo text) ON COMMIT DROP;

INSERT INTO plan_1203 VALUES
 -- caso, pago,                       cliente,                     pedido del día,             cobro, orden, deuda vieja,                saldo viejo, va a la vieja
 (1, 'cmxhp9mt30000kz07r7rsguj1', 'cmr6op1840002ld04lcr8hlky', 'cmxg3ci920009l307cpuy0jt4', 27600, 1, 'cmwwnhv1w0007kx076crullz2',  1000,  1000), -- Paula #1985 → #1553
 (2, 'cmxhpbtvq0000jt07i5yh70fh', 'cmw9vp4010006lb075ic9wjj1', 'cmxgnss790001js08b16mxkzu', 15000, 1, 'cmwwngypr0007l708fg0bwxff',  1200,  1200), -- Salsamentaria #2019 → #1552
 (3, 'cmxhte3qd000ql407yve96fi1', 'cmsuvjj720000ky04p733l3fs', 'cmxhnqidg0008kz08lqf7t4y3', 15000, 1, 'cmxg4p74i000fla08cnqo6dcv', 12500, 12500), -- Yenis #2036 → #1996
 (4, 'cmxi305u40000jn08m221gug8', 'cmvqvt6gq000dl307vzunhv7n', 'cmxgns2g6001fie085cibioz1', 23000, 1, 'cmx63rvn60008l608quaizv6t',  1000,  1000), -- Diosa #2017 → #1752 (Nequi por confirmar)
 (5, 'cmxi32en8000di707wgwzrmwh', 'cmv5g44380003lb06uejap663', 'cmxgcznis0001lc08b1fal8qu', 23000, 1, 'cmw9iqv8o000djl080nk6oqag',  1000,  1000), -- Maria Alejandra #2014 → #906
 (6, 'cmxi3hqwq000ijn086wgyzl2u', 'cmss0gecg0001i00avracektj', 'cmxi3fdxu0008jy082m7rzto2', 11500, 1, 'cmxafl2230001ju086su74bwq', 20000, 11500), -- Luzdari #2062 → #1907
 (7, 'cmxi8co58000nl00898w6v4oo', 'cmvtjzk2c0001l7084hvh6fu7', 'cmxhnc52o000ijo086qqe5yql', 23000, 1, 'cmwcajlrf000dl7087uqtcsvp', 10700, 10700), -- Martina #2035 → #1003
 (8, 'cmxj6rgq8000ijv08d83bedvc', 'cmsouqlti0000la04cunm4fj4', 'cmxhzkgxj0008lh07s9qg9fmv', 10000, 1, 'cmx4qv3x00008if08luukv2hl', 10000, 10000), -- Yajaira #2053 → #1691
 (9, 'cmxjio9g30000l2074285ssyg', 'cmvwtbpf40001l107uoaqddhu', 'cmxi7wsja0008l008z3gvjbga', 69000, 1, 'cmwtwxhsk000ojt083gc8fb9o', 34500, 34500), -- Jorge #2069 → #1463
 (9, 'cmxjio9g30000l2074285ssyg', 'cmvwtbpf40001l107uoaqddhu', 'cmxi7wsja0008l008z3gvjbga', 69000, 2, 'cmwwnj23r000el708garf4rbe', 34500, 34500); --         → #1554

-- Usuario «Sistema»; el motivo deja escrito quién lo autorizó.
INSERT INTO param_1203 VALUES ('cmqh8ca9v0005btpj5ppk1445',
  'Corrección #1203 autorizada por Ernei: el cobro de la entrega debía pagar primero el fiado más antiguo');
