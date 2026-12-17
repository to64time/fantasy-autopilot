"""The command line (fa_mlb.cli): the parser builds, every subcommand's flags parse, and the season lists read the
same way for `pitches pull` and `matchups pull` (audit B-61: no test imported the module, and a second `_seasons`
replaced the first, so `pitches pull` with no --seasons crashed). No network: the commands are stubbed."""

import ast
import inspect

import pytest

from fa_mlb import cli


def test_one_definition_per_name_in_the_module():
    tree = ast.parse(inspect.getsource(cli))
    names = [n.name for n in tree.body if isinstance(n, (ast.FunctionDef, ast.ClassDef))]
    assert sorted(set(names)) == sorted(names)


def test_seasons_parser():
    assert cli._seasons(None) is None and cli._seasons("") is None and cli._seasons("  ") is None
    assert cli._seasons("2015-2017") == [2015, 2016, 2017]
    assert cli._seasons("2024, 2025") == [2024, 2025]
    assert cli._seasons("2019 - 2020,2026") == [2019, 2020, 2026]


def _run(monkeypatch, tmp_path, argv):
    """main() with every command replaced by a recorder: returns (command name, parsed args)."""
    seen = {}
    monkeypatch.setenv("FA_MLB_DATA", str(tmp_path))
    for name in [n for n in dir(cli) if n.startswith("cmd_")]:
        monkeypatch.setattr(cli, name, lambda client, args, _n=name: seen.update(cmd=_n, args=args))
    cli.main(argv)
    return seen["cmd"], seen["args"]


@pytest.mark.parametrize("argv", [
    ["probe"], ["ids"], ["txns", "--start", "2026-07-01"], ["seed", "--date", "2026-01-01"],
    ["asof", "--at", "2026-07-02T13:00-04:00"], ["callups", "--season", "2025"], ["values"], ["pt"], ["offseason"],
    ["bids"], ["bids", "--write-plan", "x.json", "--force"], ["trades"], ["offers"], ["prospects"], ["spring"],
    ["matchups", "pull"], ["matchups", "file"], ["pitches", "pull"], ["pitches", "pack"], ["pitches", "status"],
    ["pitches", "build"], ["pitches", "verify"],
])
def test_every_subcommand_parses_and_dispatches(monkeypatch, tmp_path, argv):
    cmd, args = _run(monkeypatch, tmp_path, argv)
    assert cmd == f"cmd_{argv[0]}" and args.cmd == argv[0]


def test_pitches_pull_with_no_seasons_asks_for_every_season(monkeypatch, tmp_path):
    from fa_mlb import pitches as PX

    asked = {}

    def pull(client, root, levels, seasons, deadline, max_requests, log=None, store=None):
        asked.update(levels=levels, seasons=seasons)
        return {"ok": 0, "stopped": None}

    monkeypatch.setenv("FA_MLB_DATA", str(tmp_path))
    monkeypatch.setattr(PX, "pull", pull)
    cli.main(["pitches", "pull", "--root", str(tmp_path / "work"), "--no-store"])
    assert asked == {"levels": None, "seasons": None}
    cli.main(["pitches", "pull", "--root", str(tmp_path / "work"), "--no-store", "--seasons", "2024,2025"])
    assert asked["seasons"] == [2024, 2025]


def test_matchups_pull_reads_its_default_seasons(monkeypatch, tmp_path):
    from fa_mlb import starts as ST

    asked = {}
    monkeypatch.setenv("FA_MLB_DATA", str(tmp_path))
    monkeypatch.setattr(ST, "pull_lines", lambda client, seasons, log=None: asked.update(seasons=list(seasons)))
    cli.main(["matchups", "pull"])
    assert asked["seasons"] == list(range(2015, 2027))
