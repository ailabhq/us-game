# `unittest discover -s tests` imports this folder as the top-level package `game`, which
# hides the real one. Extending __path__ with every `game` folder on sys.path lets
# `game.scoring` and the rest resolve to the repo's package.
from pkgutil import extend_path

__path__ = extend_path(__path__, __name__)
