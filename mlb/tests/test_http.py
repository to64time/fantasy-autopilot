from datetime import datetime, timedelta, timezone

import pytest

from fa_mlb.http import USER_AGENT, PoliteClient
from fa_mlb.sources import PolicyError, check_allowed


class FakeNet:
    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []

    def __call__(self, url, headers):
        self.calls.append((url, headers))
        return self.answers.pop(0)


def client(tmp_path, net, policy=None, now=None):
    t = [now or datetime(2026, 12, 8, tzinfo=timezone.utc)]
    c = PoliteClient(root=tmp_path, transport=net, sleep=lambda s: None, now=lambda: t[0],
                     policy=policy or {"mlb_backfill": "ask", "savant_pitch_level": "ask"})
    return c, t


def test_cache_log_and_honest_user_agent(tmp_path):
    net = FakeNet([(200, b'{"a": 1}')])
    c, _ = client(tmp_path, net)
    f1 = c.get("mlb_statsapi", "summary", "https://statsapi.mlb.com/api/v1/x", {"b": 2, "a": 1})
    f2 = c.get("mlb_statsapi", "summary", "https://statsapi.mlb.com/api/v1/x", {"a": 1, "b": 2})
    assert f1.json() == {"a": 1} and not f1.from_cache and f2.from_cache
    assert len(net.calls) == 1 and net.calls[0][1]["User-Agent"] == USER_AGENT
    assert net.calls[0][0].endswith("?a=1&b=2")
    assert (tmp_path / "raw" / "fetch_log.jsonl").read_text().count("\n") == 1


def test_max_age_refetches(tmp_path):
    net = FakeNet([(200, b"1"), (200, b"2")])
    c, t = client(tmp_path, net)
    c.get("mlb_statsapi", "daily", "https://statsapi.mlb.com/api/v1/s", max_age=timedelta(minutes=20))
    t[0] += timedelta(minutes=30)
    f = c.get("mlb_statsapi", "daily", "https://statsapi.mlb.com/api/v1/s", max_age=timedelta(minutes=20))
    assert f.body == b"2"


def test_retries_transient_errors_but_not_404(tmp_path):
    net = FakeNet([(503, b""), (429, b""), (200, b"ok")])
    c, _ = client(tmp_path, net)
    assert c.get("mlb_statsapi", "summary", "https://statsapi.mlb.com/api/v1/r").body == b"ok"
    net = FakeNet([(404, b"")])
    c, _ = client(tmp_path, net)
    with pytest.raises(RuntimeError):
        c.get("mlb_statsapi", "summary", "https://statsapi.mlb.com/api/v1/missing")
    assert len(net.calls) == 1


def test_policy_gate():
    with pytest.raises(PolicyError, match="forbid automated access"):
        check_allowed("fangraphs", "summary", {})
    with pytest.raises(PolicyError, match="Kyle's word"):
        check_allowed("savant", "pitch_level", {"savant_pitch_level": "ask"})
    assert check_allowed("savant", "pitch_level", {"savant_pitch_level": "allowed"}).id == "savant"
    with pytest.raises(PolicyError, match="not one of"):
        check_allowed("chadwick_register", "pitch_level", {})


def test_wrong_host_is_refused(tmp_path):
    c, _ = client(tmp_path, FakeNet([]))
    with pytest.raises(ValueError):
        c.get("mlb_statsapi", "summary", "https://example.com/api")
