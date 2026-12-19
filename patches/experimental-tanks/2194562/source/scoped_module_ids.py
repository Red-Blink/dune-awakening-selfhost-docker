"""Pin the reviewed Linux server addresses for the 1.6.0.0 Tank candidate."""
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    'tank_scope_2194562',
    Path(__file__).resolve().parents[2] / '2141883/source/scoped_module_ids.py',
)
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)
engine.CLEAN_SHA = '0748d2bcaa1db41494bf3fdeedd8161d42550cb84d62c2a5a9b6b45da07b50f1'
engine.POOL = 0x172c7d40
engine.POOL_READY = 0x172c7d11
engine.CAVE = 0x14a13819
engine.DECODER = 0x1018b494
engine.DECODER_BYTES = '4489f0c1e810488d0d9fc81307488b44c168410fb7ce0fb73c48'
engine.SITES = (
    (0xf9f7890, '4d8b4c24e8', '4531c99090', 'mov r10d, [r12 - 8]'),
    (0xfea13ee, '488b8558ffffff', '31c09090909090', 'mov r10d, [r12]'),
    (0xfea6f64, '488b4008488945b8', '31c09090488945b8', 'mov r10, r13'),
)
engine.BASE_SITES = (
    (0xdbfdfb6, '488d3da31afdffe83e734d02', '909090909090909090909090'),
    (0xfa09880, '0f8512010000', '90e912010000'),
    (0xfea0d9f, '0f849f010000', 'e9a001000090'),
)
for name in ('CLEAN_SHA', 'POOL', 'POOL_READY', 'CAVE', 'DECODER', 'DECODER_BYTES',
             'SITES', 'BASE_SITES', 'assembly', 'compile_payload', 'build'):
    globals()[name] = getattr(engine, name)

if __name__ == '__main__':
    import sys

    clean, output = map(Path, sys.argv[1:])
    manifest = json.loads((Path(__file__).resolve().parents[1] / 'manifest.json').read_text())
    binary, generated = build(clean.read_bytes(), manifest)
    (output / 'DuneSandboxServer-Linux-Shipping.2194562-scoped-candidate').write_bytes(binary)
    (output / 'scoped-binary-manifest.json').write_text(json.dumps(generated, indent=2) + '\n')
    print(generated['patchedSha256'])
