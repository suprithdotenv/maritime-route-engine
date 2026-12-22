"""Small thread-safe LRU cache with optional pinned entries (never evicted)."""
from __future__ import annotations

import threading
from collections import OrderedDict
from typing import Any, Dict, Hashable, Iterator, Optional, Tuple


class LRUCache:
    def __init__(self, maxsize: int):
        self.maxsize = maxsize
        self._data: "OrderedDict[Hashable, Any]" = OrderedDict()
        self._pinned: Dict[Hashable, Any] = {}
        self._lock = threading.Lock()

    def get(self, key: Hashable, default: Optional[Any] = None) -> Any:
        with self._lock:
            if key in self._pinned:
                return self._pinned[key]
            if key in self._data:
                self._data.move_to_end(key)
                return self._data[key]
            return default

    def put(self, key: Hashable, value: Any) -> None:
        with self._lock:
            if key in self._pinned:
                return
            self._data[key] = value
            self._data.move_to_end(key)
            while len(self._data) > self.maxsize:
                self._data.popitem(last=False)

    def pin(self, key: Hashable, value: Any) -> None:
        with self._lock:
            self._data.pop(key, None)
            self._pinned[key] = value

    def items(self) -> Iterator[Tuple[Hashable, Any]]:
        with self._lock:
            snapshot = list(self._pinned.items()) + list(self._data.items())
        return iter(snapshot)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()

    def __len__(self) -> int:
        return len(self._pinned) + len(self._data)

    def __contains__(self, key: Hashable) -> bool:
        return key in self._pinned or key in self._data
