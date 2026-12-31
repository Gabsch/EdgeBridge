"""Measure only the child workerd belonging to the caller. Linux and Python 3."""
import ctypes,sys,time,pathlib,os
pid=int(sys.argv[1])
status=(pathlib.Path('/proc')/str(pid)/'status')
def sample():
    rows=dict(line.strip().split(':',1) for line in status.read_text().splitlines() if ':' in line)
    assert rows['Name'].strip()=='workerd' and int(rows['PPid'])==os.getppid()
    return int(rows['VmHWM'].split()[0])
lib=ctypes.CDLL(None)
clock=ctypes.c_int()
assert lib.clock_getcpuclockid(pid,ctypes.byref(clock))==0
for line in sys.stdin:
    assert line=='now\n'
    high=sample()
    print(time.clock_gettime_ns(clock.value),high,flush=True)
