"""Pin the reviewed Linux server addresses for the 1.6.0.2 Tank candidate."""
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    'tank_scope_2201293',
    Path(__file__).resolve().parents[2] / '2141883/source/scoped_module_ids.py',
)
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)
engine.CLEAN_SHA = '53dcd43e39ab6a4aaaed0f9181a824c83bac1ba5b51aaeabbb0bf59397497993'
engine.POOL = 0x172da940
engine.POOL_READY = 0x172da911
engine.CAVE = 0x14a25819
engine.DECODER = 0x10199ce4
engine.DECODER_BYTES = '4489f0c1e810488d0d4f0c1407488b44c168410fb7ce0fb73c48'
engine.SITES = (
    (0xfa060e0, '4d8b4c24e8', '4531c99090', 'mov r10d, [r12 - 8]'),
    (0xfeafc3e, '488b8558ffffff', '31c09090909090', 'mov r10d, [r12]'),
    (0xfeb57b4, '488b4008488945b8', '31c09090488945b8', 'mov r10, r13'),
)
engine.BASE_SITES = (
    (0xdc06466, '488d3da31afdffe8ded64d02', '909090909090909090909090'),
    (0xfa180d0, '0f8512010000', '90e912010000'),
    (0xfeaf5ef, '0f849f010000', 'e9a001000090'),
)
for name in ('CLEAN_SHA', 'POOL', 'POOL_READY', 'CAVE', 'DECODER', 'DECODER_BYTES',
             'SITES', 'BASE_SITES', 'assembly', 'compile_payload', 'build'):
    globals()[name] = getattr(engine, name)

if __name__ == '__main__':
    import sys

    clean, output = map(Path, sys.argv[1:])
    manifest = json.loads((Path(__file__).resolve().parents[1] / 'manifest.json').read_text())
    binary, generated = build(clean.read_bytes(), manifest)
    (output / 'DuneSandboxServer-Linux-Shipping.2201293-scoped-candidate').write_bytes(binary)
    (output / 'scoped-binary-manifest.json').write_text(json.dumps(generated, indent=2) + '\n')
    print(generated['patchedSha256'])
