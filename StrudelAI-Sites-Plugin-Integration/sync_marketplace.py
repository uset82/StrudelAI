"""Build the Codex desktop package from the directory plugin's shared release files."""

import argparse
import base64
import hashlib
import json
from pathlib import Path


SOURCE = Path(__file__).resolve().parent / "public-plugin"
DESKTOP = SOURCE / "codex"
VERSION = "0.1.3"
CALLBACK_PORT = 32471


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def contents():
    plugin = json.loads((SOURCE / "plugin.json").read_bytes())
    listing = plugin["extensions"]["com.openai"]["interface"]
    server = json.loads((SOURCE / "mcp.json").read_bytes())["mcpServers"]["strudelai"]
    auth = server["extensions"]["com.openai"]["auth"]
    endpoint = server["url"]
    # Codex binds a loopback callback to the first nine bytes of the MCP URL's SHA-256.
    callback_id = base64.urlsafe_b64encode(hashlib.sha256(endpoint.encode()).digest()[:9]).decode()
    manifest = {
        "name": plugin["name"],
        "version": VERSION,
        "description": plugin["description"],
        "author": {"name": listing["developerName"]},
        "homepage": plugin["homepage"],
        "repository": plugin["repository"],
        "keywords": plugin["keywords"],
        "skills": "./skills/",
        "mcpServers": "./.mcp.json",
        "interface": listing,
        "extensions": {
            "com.openai": {"onboardingSkill": plugin["extensions"]["com.openai"]["onboardingSkill"]}
        },
    }
    mcp = {
        "type": "http",
        "url": endpoint,
        "scopes": auth["baseScopes"],
        # Codex takes the resource from protected-resource discovery. A static
        # override would add a second resource parameter to the Auth0 request.
        "oauth": {
            "clientId": auth["client"]["clientId"],
            "callbackUrl": f"http://127.0.0.1:{CALLBACK_PORT}/callback/{callback_id}",
            "callbackPort": CALLBACK_PORT,
        },
    }
    yield ".codex-plugin/plugin.json", json_bytes(manifest)
    yield ".mcp.json", json_bytes({"mcpServers": {"strudelai": mcp}})
    yield "skills/paired-studio/SKILL.md", (SOURCE / "skills/paired-studio/SKILL.md").read_bytes()
    yield "assets/strudelai.png", (SOURCE / "assets/strudelai.png").read_bytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the committed desktop package")
    args = parser.parse_args()
    for name, data in contents():
        target = DESKTOP / name
        if args.check:
            actual = target.read_bytes() if target.is_file() else None
            if actual is not None and name.endswith((".json", ".md")):
                actual = actual.replace(b"\r\n", b"\n")
                data = data.replace(b"\r\n", b"\n")
            if actual != data:
                parser.exit(1, f"Desktop package differs from its source: {name}\n")
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
    print(f"StrudelAI desktop marketplace package {VERSION} is up to date.")


if __name__ == "__main__":
    main()
