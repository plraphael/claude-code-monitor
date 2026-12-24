"""When a helper must stop: the "Both must" rules of helpers/README.md."""

import os
import select
import signal
import sys
import time

STDIN, STDOUT = 0, 1
PARENT = os.getppid()

# Writing to a closed standard output ends the program, with no traceback.
signal.signal(signal.SIGPIPE, signal.SIG_DFL)


def wait(seconds, source=None):
    """Waits until `source`, a file descriptor, has data (True) or the time is
    up (False). Ends the program instead once nobody is there to read it."""
    watched = select.poll()
    # Asking for no event still reports the reader going away.
    watched.register(STDOUT, 0)
    if '--stdin-lifeline' in sys.argv:
        watched.register(STDIN, select.POLLIN)
    if source is not None:
        watched.register(source, select.POLLIN)
    deadline = time.monotonic() + seconds
    while True:
        left = max(0, deadline - time.monotonic())
        ready = dict(watched.poll(left * 1000))
        is_let_go = STDIN in ready and not os.read(STDIN, 4096)
        if is_let_go or STDOUT in ready or os.getppid() != PARENT:
            sys.exit(0)
        if source in ready:
            return True
        if left == 0:
            return False
