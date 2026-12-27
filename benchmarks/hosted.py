"""Probe the deployed #5 sample. Pipe HTTPS origin and optional OAI-Sites-Authorization
header value on separate lines to python3 benchmarks/hosted.py OUTPUT.json.
Each observation uses a fresh curl process. Times include the client network path.
"""
import json
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from email.parser import BytesHeaderParser
from pathlib import Path

REVISION = "e491406cd15f7aacbe0c8dec792811d5d8ade964"
ASSEMBLY = "c129967b-e781-4191-90a1-e8e735bc3fdc"
CURL = ["curl", "-q", "-sS", "-i", "--suppress-connect-headers", "--max-time", "25",
        "--proto", "=https", "--write-out", r"\n%{http_code} %{time_total} %{time_starttransfer}",
        "--config", "-"]


def validate(response, value):
    head, body = response.rsplit(b"\r\n\r\n", 1)
    headers = BytesHeaderParser().parsebytes(head.split(b"\r\n\r\n")[-1].split(b"\r\n", 1)[1])
    if headers.get("X-EdgeBridge-Revision") != REVISION:
        return "revision"
    if headers.get("Content-Type") != "application/json; charset=utf-8":
        return "content-type"
    reply = json.loads(body)
    scope = reply["scope"]
    if type(scope) is not int or scope < 1 or any(
        headers.get(key) != str(scope) for key in ("X-Sample-Scope", "X-Probe-Scope")
    ):
        return "scope"
    if headers.get("X-Probe-Disposals") != "1":
        return "disposal"
    if reply != {"input": value, "output": value[::-1].upper(), "scope": scope}:
        return "body"
    return None


def verify_build(config, origin):
    # Separate identity check after the timing series, never a latency sample.
    request = config + f'url = "{origin.rstrip("/")}/verify?q=BenchAssembly"\n'
    result = subprocess.run(CURL, input=request.encode(), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL)
    try:
        response, stats = result.stdout.rsplit(b"\n", 1)
        obj = json.loads(response.rsplit(b"\r\n\r\n", 1)[1])
        return (result.returncode == 0 and stats.split()[0] == b"200"
                and obj["audit"]["revision"] == REVISION and obj["assemblyId"] == ASSEMBLY
                and obj["input"] == "BenchAssembly" and obj["framework"] == ".NET 10.0.16")
    except (ValueError, KeyError, TypeError, IndexError):
        return False


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    origin = sys.stdin.readline().rstrip("\r\n")
    auth = sys.stdin.readline().rstrip("\r\n")
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]+)?/?", origin):
        raise SystemExit("Expected an HTTPS origin")
    if not re.fullmatch(r'[ -~]*', auth) or '"' in auth or "\\" in auth:
        raise SystemExit("Invalid header value")
    config = 'header = "Cache-Control: no-cache"\n'
    if auth:
        config += f'header = "OAI-Sites-Authorization: {auth}"\n'

    def observe(index):
        wave = 0 if index < 10 else 1 + (index - 10) // 4
        phase = "wave" if wave else "sequential" if index else "first"
        row = dict(phase=phase, wave=wave, status=0, totalUs=None, ttfbUs=None, error=None)
        value = f"Case{index:06d}"
        request = config + f'url = "{origin.rstrip("/")}/api/reverse/{value}"\n'
        result = subprocess.run(CURL, input=request.encode(), stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL)
        try:
            response, stats = result.stdout.rsplit(b"\n", 1)
            status, total, first = stats.split()
            row.update(status=int(status), totalUs=round(float(total) * 1_000_000),
                       ttfbUs=round(float(first) * 1_000_000))
            row["error"] = validate(response, value) if row["status"] == 200 else "status"
        except (ValueError, KeyError, TypeError, IndexError):
            row["error"] = "response"
        if result.returncode:
            row["error"] = "timeout" if result.returncode == 28 else "transport"
        return row

    with Path(sys.argv[1]).open("x", encoding="utf-8") as out:
        samples = [observe(i) for i in range(10)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            for start in (10, 14, 18):
                samples.extend(pool.map(observe, range(start, start + 4)))
        failures = sum(row["error"] is not None for row in samples)
        verified = verify_build(config, origin)
        report = dict(schema=1, applicationRevision=REVISION,
                      managedAssemblyId=ASSEMBLY if verified else None,
                      samples=samples, failures=failures)
        out.write(json.dumps(report, indent=2) + "\n")
    return int(failures != 0 or not verified)


if __name__ == "__main__":
    sys.exit(main())
