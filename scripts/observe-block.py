"""Read Core events for the test fixture, then capture the mod's persisted state."""
import json
import pathlib
import subprocess

proc = subprocess.Popen(['hc', 'events', '--json', '--label', 'herdr-workflows.step=blocked-a'], stdout=subprocess.PIPE, text=True)
def blocked(value):
    if isinstance(value, dict):
        return value.get('state') == 'blocked' or any(blocked(v) for v in value.values())
    return isinstance(value, list) and any(blocked(v) for v in value)
try:
    for line in proc.stdout:
        event = json.loads(line)
        if blocked(event):
            pathlib.Path('/tmp/herdr-workflows-block-event.json').write_text(json.dumps(event, indent=2))
            print(json.dumps(event), flush=True)
            break
finally:
    proc.terminate()
