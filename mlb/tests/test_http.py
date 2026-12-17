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


# --- the cache at a window's close (audit B-16) ----------------------------------------------------------------------

def test_a_copy_fetched_inside_the_window_is_fetched_once_more_after_it_closes(tmp_path):
    from datetime import date

    from fa_mlb.http import window

    end = date(2027, 11, 30)  # a season's window
    url = "https://statsapi.mlb.com/api/v1/stats"
    net = FakeNet([(200, b"partial"), (200, b"final")])
    c, t = client(tmp_path, net, now=datetime(2027, 7, 1, tzinfo=timezone.utc))
    assert c.get("mlb_statsapi", "summary", url, **window(end, today=date(2027, 7, 1))).body == b"partial"
    # Months later, the window long closed: the mid-season copy is not final, so it is fetched once more ...
    t[0] = datetime(2028, 1, 5, tzinfo=timezone.utc)
    w = window(end, today=date(2028, 1, 5))
    assert w["max_age"] is None
    f = c.get("mlb_statsapi", "summary", url, **w)
    assert f.body == b"final" and not f.from_cache
    # ... and then kept for good.
    t[0] = datetime(2029, 1, 5, tzinfo=timezone.utc)
    f = c.get("mlb_statsapi", "summary", url, **window(end, today=date(2029, 1, 5)))
    assert f.body == b"final" and f.from_cache and len(net.calls) == 2


def test_a_window_is_open_through_the_settle_days_and_final_from_the_day_after():
    from datetime import date

    from fa_mlb.http import window

    day = date(2027, 6, 1)
    assert window(day, today=date(2027, 6, 4))["max_age"] == timedelta(hours=6)
    w = window(day, today=date(2027, 6, 5))
    assert w["max_age"] is None and w["final_after"] == datetime(2027, 6, 5, tzinfo=timezone.utc)


def test_a_torn_meta_file_is_a_cache_miss_not_a_crash(tmp_path):
    url = "https://statsapi.mlb.com/api/v1/t"
    net = FakeNet([(200, b"one"), (200, b"two")])
    c, _ = client(tmp_path, net)
    c.get("mlb_statsapi", "summary", url)
    _, meta = c._paths(url)
    meta.write_text('{"fetched_at": "2026-12-0')  # cut off mid-write
    f = c.get("mlb_statsapi", "summary", url)
    assert f.body == b"two" and not f.from_cache
    assert c.get("mlb_statsapi", "summary", url).from_cache
    assert not list(meta.parent.glob("*.tmp"))  # written under a temporary name, then renamed


def test_retry_after_is_honoured_up_to_the_cap_and_the_error_reports_the_real_tries(tmp_path):
    from fa_mlb.http import RETRY_AFTER_CAP_S, HTTPStatusError

    slept = []
    net = FakeNet([(429, b"", {"Retry-After": "30"}), (429, b"", {"retry-after": "9999"}), (200, b"ok")])
    c = PoliteClient(root=tmp_path, transport=net, sleep=slept.append,
                     now=lambda: datetime(2026, 12, 8, tzinfo=timezone.utc), policy={})
    assert c.get("mlb_statsapi", "summary", "https://statsapi.mlb.com/api/v1/ra").body == b"ok"
    assert 30.0 in slept and RETRY_AFTER_CAP_S in slept
    net = FakeNet([(404, b"")])
    c, _ = client(tmp_path, net)
    with pytest.raises(HTTPStatusError) as e:
        c.get("mlb_statsapi", "summary", "https://statsapi.mlb.com/api/v1/gone")
    assert e.value.tries == 1 and "after 1 tries" in str(e.value)
