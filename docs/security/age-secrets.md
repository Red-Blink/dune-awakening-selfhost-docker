# Age-encrypted runtime secrets

**Status:** Current | **Last Updated:** December 2026

This optional backend encrypts the server-login password and username
secrets at rest. Existing installations remain on plaintext until an
operator explicitly migrates them.

## Prerequisites

Build the current orchestrator image on the Docker host before migrating.
If you already migrated on an older version, rebuild and run both verification
commands below before the next restart. Keep your existing identity and KEK.

```bash
docker compose build orchestrator
```

The Console, Autoscaler and Coriolis Coordinator use a temporary container
from that image to read migrated logins. It has no network, Docker socket
or persistent output log. It mounts the helper library and the two key files
read-only. Allow the account running the services to read the files. Use the
same account for migration. Keep the Docker host paths absolute and avoid
commas, double quotes and newlines.

Install `age` and Python's `cryptography` package before configuring the
backend. Package names for common distributions are:

```text
Debian/Ubuntu: age python3-cryptography
Fedora/RHEL:   age python3-cryptography
Arch:          age python-cryptography
Alpine:        age py3-cryptography
```

Confirm both dependencies before migration:

```bash
age --version
python3 -c 'from cryptography.hazmat.primitives.ciphers.aead import AESGCM'
```

## Create the identity and wrapped KEK

Keep the age identity outside the repository and outside normal runtime
backups. The following example uses `/etc/dune/age`; adjust ownership for
the account that runs Dune:

```bash
sudo install -d -m 700 -o "$USER" /etc/dune/age
age-keygen -o /etc/dune/age/identity.txt
age-keygen -y /etc/dune/age/identity.txt > /etc/dune/age/recipient.txt
openssl rand -hex 32 | age --encrypt -R /etc/dune/age/recipient.txt -o /etc/dune/age/kek.age
chmod 600 /etc/dune/age/identity.txt /etc/dune/age/kek.age
```

Set absolute paths in `.env`:

```dotenv
DUNE_KEK_FILE=/etc/dune/age/kek.age
DUNE_AGE_IDENTITY_FILE=/etc/dune/age/identity.txt
```

Back up the identity and wrapped KEK separately. Losing either makes the
encrypted secrets unrecoverable.

## Migrate and verify

Migration checks that the helper can read the new encrypted value before
writing it. Verification and cleanup check both host and helper. If a check
fails, resolve the image or file access problem before removing any plaintext.

Run the migration separately for each currently supported secret:

```bash
runtime/scripts/dune secrets migrate server-login-password-secret --dry-run
runtime/scripts/dune secrets migrate server-login-password-secret
runtime/scripts/dune secrets verify server-login-password-secret

runtime/scripts/dune secrets migrate username-server-login-secret --dry-run
runtime/scripts/dune secrets migrate username-server-login-secret
runtime/scripts/dune secrets verify username-server-login-secret
```

After verifying services can start with the encrypted values, remove each
legacy plaintext through the guarded command:

```bash
runtime/scripts/dune secrets cleanup-legacy server-login-password-secret
runtime/scripts/dune secrets cleanup-legacy username-server-login-secret
```

Cleanup removes only the two legacy secret files. The Director still needs
plaintext logins in `runtime/director/config/director_config.ini` at startup.
Protect this generated file, all backups containing it and access to Docker.

After migration, the `.enc` file or migration marker is permanent migration
history. If backend configuration is missing, an artifact is unreadable, or
decryption fails, launchers stop instead of generating or using plaintext.
Restore the identity, KEK, and encrypted payload from backup; do not delete
the artifacts to bypass the safety check.
