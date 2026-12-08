from fa_mlb.crosswalk import (Link, Person, fantrax_role, match_by_name, normalize_name, resolve_links)


def test_normalize_name():
    assert normalize_name("Encarnación-Strand, Christian") == "christian encarnacion strand"
    assert normalize_name("Gutierrez-Contreras II, Paul") == "paul gutierrez contreras"
    assert normalize_name("Jazz Chisholm Jr.") == "jazz chisholm"
    assert normalize_name("Lin, Chun Hsi") == normalize_name("Chun-Hsi Lin")


def test_fantrax_role_splits_only_the_suffix():
    assert fantrax_role("Ohtani-P, Shohei") == ("Ohtani, Shohei", "pitcher")
    assert fantrax_role("Ohtani-H, Shohei") == ("Ohtani, Shohei", "hitter")
    assert fantrax_role("Crow-Armstrong, Pete") == ("Crow-Armstrong, Pete", "both")
    assert fantrax_role("Smith-Shawver, AJ") == ("Smith-Shawver, AJ", "both")


def test_agreeing_links_make_one_edge_with_both_methods():
    cw = resolve_links([Link("fantrax", "02yc4", 660271, "sfbb"), Link("fantrax", "02yc4", 660271, "rotowire(sfbb)")])
    assert cw.lookup("fantrax", "02yc4") == 660271
    assert cw.edges[0].methods == ("rotowire(sfbb)", "sfbb")
    assert not cw.conflicts


def test_disagreeing_links_are_a_conflict_not_a_guess():
    cw = resolve_links([Link("yahoo", "123", 1, "sfbb"), Link("yahoo", "123", 2, "statsapi")])
    assert cw.lookup("yahoo", "123") is None
    assert cw.conflicts[0]["reason"] == "id sources disagree"


def test_two_ids_for_one_person_drop_both_except_fangraphs():
    cw = resolve_links([Link("espn", "a", 7, "sfbb"), Link("espn", "b", 7, "sfbb")])
    assert not cw.edges and cw.conflicts
    cw = resolve_links([Link("fangraphs", "sa3012345", 7, "chadwick"), Link("fangraphs", "31000", 7, "sfbb")])
    assert len(cw.edges) == 2  # a prospect's pre-debut id and his numeric id both stay in use


PEOPLE = [
    Person(1, "Will Smith", "1995-03-28", "LAD", False),
    Person(2, "Will Smith", "1989-07-10", "KC", True),
    Person(3, "Luis Garcia", "2000-05-16", "WSH", False),
    Person(4, "Luis Garcia", "1996-12-13", "LAA", False),
    Person(5, "Shohei Ohtani", "1994-07-05", "LAD", False, two_way=True),
]


def test_name_match_is_unique_within_org_and_role_aware():
    cw = resolve_links([])
    records = [
        {"source_id": "a", "name": "Smith, Will", "role": "both", "team": "LAD", "position": "C"},
        {"source_id": "b", "name": "Smith, Will", "role": "both", "team": None, "position": "RP"},
        {"source_id": "c", "name": "Garcia, Luis", "role": "both", "team": None, "position": "2B"},
        {"source_id": "d", "name": "Ohtani-P, Shohei", "role": "pitcher", "team": "LAD", "position": "SP"},
        {"source_id": "e", "name": "Nobody, Real", "role": "both", "team": "NYY", "position": "SS"},
    ]
    records[3]["name"], records[3]["role"] = fantrax_role(records[3]["name"])
    match_by_name(cw, "fantrax", records, PEOPLE)
    assert cw.lookup("fantrax", "a") == 1  # the catcher, in his org
    assert cw.lookup("fantrax", "b") == 2  # no team: unique among pitchers named Will Smith
    assert cw.lookup("fantrax", "c") is None  # two hitters named Luis Garcia and no team: never guessed
    assert cw.lookup("fantrax", "d", "pitcher") == 5
    assert [u["source_id"] for u in cw.unmatched] == ["e"]
    assert any(c["source_id"] == "c" for c in cw.conflicts)
