"""devnow.py PIN T0 -> the pinned clock now: PIN + (now - T0), as YYYY-MM-DDTHH:MM:SS.sssZ."""
import datetime
import sys
import time

pin = datetime.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00"))
now = pin + datetime.timedelta(seconds=time.time() - float(sys.argv[2]))
print(now.astimezone(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"))
