"""Pin the reviewed Linux server addresses for the 1.6.0.1 Tank candidate."""
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    'tank_scope_2196818',
    Path(__file__).resolve().parents[2] / '2141883/source/scoped_module_ids.py',
)
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)
engine.CLEAN_SHA = '249f8ea80582d6d67d4cc2a5d01405e6a40c8831704747c7535ac33bc569c272'
engine.POOL = 0x172cd040
engine.POOL_READY = 0x172cd011
engine.CAVE = 0x14a18819
engine.DECODER = 0x101909d4
engine.DECODER_BYTES = '4489f0c1e810488d0d5fc61307488b44c168410fb7ce0fb73c48'
engine.SITES = (
    (0xf9fcdd0, '4d8b4c24e8', '4531c99090', 'mov r10d, [r12 - 8]'),
    (0xfea692e, '488b8558ffffff', '31c09090909090', 'mov r10d, [r12]'),
    (0xfeac4a4, '488b4008488945b8', '31c09090488945b8', 'mov r10, r13'),
)
engine.BASE_SITES = (
    (0xdc02006, '488d3da31afdffe82e884d02', '909090909090909090909090'),
    (0xfa0edc0, '0f8512010000', '90e912010000'),
    (0xfea62df, '0f849f010000', 'e9a001000090'),
)
for name in ('CLEAN_SHA', 'POOL', 'POOL_READY', 'CAVE', 'DECODER', 'DECODER_BYTES',
             'SITES', 'BASE_SITES', 'assembly', 'compile_payload', 'build'):
    globals()[name] = getattr(engine, name)

if __name__ == '__main__':
    import sys

    clean, output = map(Path, sys.argv[1:])
    manifest = json.loads((Path(__file__).resolve().parents[1] / 'manifest.json').read_text())
    binary, generated = build(clean.read_bytes(), manifest)
    (output / 'DuneSandboxServer-Linux-Shipping.2196818-scoped-candidate').write_bytes(binary)
    (output / 'scoped-binary-manifest.json').write_text(json.dumps(generated, indent=2) + '\n')
    print(generated['patchedSha256'])
