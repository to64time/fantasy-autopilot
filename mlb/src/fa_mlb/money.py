"""What a payroll costs in real money in the AAA league, and the room under the luxury tax line.

FODS's money page (`/league/irl-financials`) bills a buy-in of $0.40 per $1M of payroll up to the tax line (Gwinnett's
2026: $96.40 at the $241M line) plus the CBA's luxury tax on every $1M over, by band, at first-time, second-season and
third-season rates (a team over two straight seasons is a repeat offender). All amounts here are payroll dollars except
`buy_in`, `tax` and `real_cost`, which are the real US dollars an owner pays. Inputs: `leagues/baseball/offseason-2027.json`
`money`.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

INPUTS = Path(__file__).resolve().parents[3] / "leagues" / "baseball" / "offseason-2027.json"


def load_inputs(path: str | Path | None = None) -> dict:
    return json.loads(Path(path or INPUTS).read_text())


@dataclass(frozen=True)
class Money:
    tax_line: dict[int, float]
    later_line: float
    min_salary: dict[int, float]
    min_step: float
    per_million: float
    bands: list[dict]

    @classmethod
    def from_inputs(cls, inputs: dict) -> "Money":
        m = inputs["money"]
        tl = {int(k): float(v) for k, v in m["taxLine"].items() if k.isdigit()}
        ms = {int(k): float(v) for k, v in m["minSalary"].items() if k.isdigit()}
        return cls(tl, float(m["taxLine"]["later"]), ms, float(m["minSalary"]["stepAfter"]),
                   float(m["buyInPerMillion"]), m["taxRates"])

    def line(self, year: int) -> float:
        return self.tax_line.get(year, self.later_line)

    def minimum(self, year: int) -> float:
        if year in self.min_salary:
            return self.min_salary[year]
        last = max(self.min_salary)
        return self.min_salary[last] + self.min_step * (year - last)

    def buy_in(self, payroll: float, year: int) -> float:
        return round(min(max(payroll, 0.0), self.line(year)) / 1e6 * self.per_million, 2)

    def tax(self, payroll: float, year: int, offense: int = 1) -> float:
        """Luxury tax in real dollars. `offense` 1 = first season over, 2 = second straight, 3+ = third."""
        over = payroll - self.line(year)
        if over <= 0:
            return 0.0
        key = {1: "first", 2: "second"}.get(offense, "third")
        tax, lower = 0.0, 0.0
        for b in self.bands:
            upper = b["overUpTo"] if b["overUpTo"] is not None else float("inf")
            part = min(over, upper) - lower
            if part > 0:
                tax += part / 1e6 * b[key]
            if over <= upper:
                break
            lower = upper
        return round(tax, 2)

    def real_cost(self, payroll: float, year: int, offense: int = 1) -> float:
        return round(self.buy_in(payroll, year) + self.tax(payroll, year, offense), 2)

    def room(self, payroll: float, year: int) -> float:
        return self.line(year) - payroll


def offenses(payrolls: dict[int, float], money: Money, first_year: int, prior_over: int = 0) -> dict[int, int]:
    """The offense count each season would carry if over: 1 + straight seasons over before it.

    `prior_over` = how many straight seasons over the team already has before `first_year` (Gwinnett: 1, 2026)."""
    out, streak = {}, prior_over
    for y in sorted(k for k in payrolls if k >= first_year):
        out[y] = streak + 1
        streak = streak + 1 if payrolls[y] > money.line(y) else 0
    return out
