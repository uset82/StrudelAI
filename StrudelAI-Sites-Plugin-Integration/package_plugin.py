"""Build or verify the public StrudelAI plugin archive with Python 3."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import tempfile
from zipfile import ZIP_STORED, ZipFile, ZipInfo


HERE = Path(__file__).resolve().parent
SOURCE = HERE / "public-plugin"
ARCHIVE = HERE / "StrudelAI-plugin.zip"
# Only these published components belong in the upload. The integration handoff
# and any local credentials or reviewer recordings live outside this list.
MEMBERS = (
    "plugin.json",
    "mcp.json",
    "skills/paired-studio/SKILL.md",
    "assets/strudelai.png",
)
TOOLS = {"pair_studio", "read_studio", "edit_tracks", "mix_tracks", "edit_status", "control_decks"}


def build():
    stream = io.BytesIO()
    with ZipFile(stream, "w", compression=ZIP_STORED) as bundle:
        for member in MEMBERS:
            source = SOURCE / member
            data = source.read_bytes()
            if member.endswith((".md", ".json")):
                data = data.replace(b"\r\n", b"\n")
            entry = ZipInfo(member, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            bundle.writestr(entry, data)
    return stream.getvalue()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate(data):
    with ZipFile(io.BytesIO(data)) as bundle:
        require(bundle.namelist() == list(MEMBERS), "Unexpected ZIP entries")
        require(bundle.testzip() is None, "ZIP checksum failure")
        manifest = json.loads(bundle.read("plugin.json"))
        extension = manifest["extensions"]["com.openai"]
        listing = extension["interface"]
        require(manifest["name"] == "strudelai", "Incorrect plugin identity")
        require(len(listing["shortDescription"]) <= 30, "Directory subtitle exceeds 30 characters")
        require(listing["category"] == "Creativity", "Incorrect directory category")
        require(extension["onboardingSkill"] == "./skills/paired-studio/SKILL.md", "Incorrect skill path")
        for field in ("logo", "composerIcon"):
            icon = bundle.read(listing[field].removeprefix("./"))
            require(icon[:8] == b"\x89PNG\r\n\x1a\n" and icon[12:16] == b"IHDR", "Invalid PNG")
            width, height = struct.unpack(">II", icon[16:24])
            require(256 <= width == height <= 4096 and len(icon) <= 5 * 1024 * 1024, "Invalid icon size")

        servers = json.loads(bundle.read("mcp.json"))["mcpServers"]
        require(list(servers) == ["strudelai"], "Expected one remote StrudelAI server")
        server = servers["strudelai"]
        require(server["type"] == "streamable-http" and
                server["url"] == "https://strudelai.uset182.chatgpt.site/api/strudel-plugin/mcp",
                "Incorrect public MCP route")
        auth = server["extensions"]["com.openai"]["auth"]
        require(auth["type"] == "oauth" and auth["baseScopes"] == ["studio:control"], "Incorrect OAuth scope")
        cases = extension["review"]["test_cases"]
        require(len(cases["positive"]) == 6 and len(cases["negative"]) == 3, "Expected six positive and three negative cases")
        expected_tools = set()
        for case in cases["positive"]:
            require(case["expected_behavior"].strip() and case["prompt"].strip(), "Incomplete positive review case")
            expected_tools.update(name.strip() for name in case["tools_triggered"].split(","))
        require(expected_tools == TOOLS, "Review cases do not cover the public tools")

        missing = [field for field in ("developerName", "websiteURL", "supportURL", "privacyPolicyURL",
                                      "termsOfServiceURL") if not listing.get(field)]
        if not extension["review"].get("demo_recording_url"):
            missing.append("review.demo_recording_url")
        return missing


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the existing ZIP against its sources")
    parser.add_argument("--require-listing", action="store_true",
                        help="fail if any publisher, policy, or recording field tracked here is missing")
    args = parser.parse_args()
    expected = build()
    if args.check:
        if not ARCHIVE.is_file():
            parser.exit(1, f"Missing {ARCHIVE.name}. Run the builder first.\n")
        data = ARCHIVE.read_bytes()
        require(data == expected, "ZIP differs from its current sources")
    else:
        data = expected
    missing = validate(data)
    if args.require_listing and missing:
        parser.exit(1, "Missing listing information: " + ", ".join(missing) + "\n")
    if not args.check:
        with tempfile.NamedTemporaryFile(dir=HERE, delete=False) as draft:
            draft_path = Path(draft.name)
        try:
            draft_path.write_bytes(data)
            os.replace(draft_path, ARCHIVE)
        finally:
            draft_path.unlink(missing_ok=True)
    print(f"{ARCHIVE.name} | {len(data):,} bytes | SHA-256 {hashlib.sha256(data).hexdigest()}")
    print(f"Verified {len(MEMBERS)} files, one OAuth MCP server, and nine review cases.")
    if missing:
        print("Still needed for public listing: " + ", ".join(missing))


if __name__ == "__main__":
    main()
