"""Training schedule semantics shared by the writer and the provenance audit."""
from __future__ import annotations


def effective_densify_until(requested: object, iters: object) -> int:
    """Return the step where densification actually stops.

    The native trainer treats 0 as its default (last 10% of training) and
    cannot densify past the final step, so a request above iters is clipped.
    """
    it = max(0, int(iters or 0))
    req = max(0, int(requested or 0))
    if req > 0:
        return min(req, it) if it > 0 else req
    return (it * 9) // 10 if it > 0 else 0
