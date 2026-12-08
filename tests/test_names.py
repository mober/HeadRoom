"""Jeder globale Name, den eine Funktion in headroom/ benutzt, muss im Modul definiert oder importiert sein.
Fängt fehlende Importe nach dem Verschieben von Code ab (z. B. TYPE_DE nach assets.py, aber in market.py nicht
importiert → jede Suche scheiterte erst zur Laufzeit mit NameError). Liest den Bytecode, ruft nichts auf."""
import builtins
import dis
import importlib
import os
import pkgutil
import sys
import tempfile
import types
import unittest

os.environ.setdefault("WATCHLIST_DATA", tempfile.mkdtemp(prefix="headroom-test-names-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import headroom


def code_objects(code):
    yield code
    for c in code.co_consts:
        if isinstance(c, types.CodeType):
            yield from code_objects(c)


def missing_globals(module):
    """[(Funktion, Name)] für globale Namen, die weder im Modul noch eingebaut sind."""
    with open(module.__file__, encoding="utf-8") as f:
        top = compile(f.read(), module.__file__, "exec")
    known = set(vars(module)) | set(dir(builtins))
    out = []
    for code in code_objects(top):
        for ins in dis.get_instructions(code):
            if ins.opname in ("LOAD_GLOBAL", "LOAD_NAME") and ins.argval not in known:
                out.append((code.co_name, ins.argval))
    return out


class NamesTest(unittest.TestCase):
    def test_every_global_name_is_defined(self):
        mods = [importlib.import_module(f"headroom.{m.name}") for m in pkgutil.iter_modules(headroom.__path__)]
        self.assertGreater(len(mods), 15)
        for mod in mods:
            with self.subTest(module=mod.__name__):
                self.assertEqual(missing_globals(mod), [])

    def test_check_finds_a_missing_import(self):
        mod = types.ModuleType("probe")
        path = os.path.join(tempfile.mkdtemp(), "probe.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write("from os import path\n\ndef f():\n    return TYPE_DE.get(path.sep)\n")
        mod.__file__ = path
        exec(compile(open(path, encoding="utf-8").read(), path, "exec"), vars(mod))
        self.assertEqual(missing_globals(mod), [("f", "TYPE_DE")])


if __name__ == "__main__":
    unittest.main()
