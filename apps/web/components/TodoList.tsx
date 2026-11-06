import { DecisionButtons } from "@/components/DecisionButtons";
import type { TodoItem } from "@/lib/todo";
import { when } from "@/lib/format";
import { actUrl } from "@/lib/act";

const TAGS: Record<TodoItem["kind"], { text: string; tone: string }> = {
  exception: { text: "Blocked", tone: "bad" },
  approve: { text: "Approve", tone: "warn" },
  "by-hand": { text: "By hand", tone: "warn" },
  scan: { text: "Scan", tone: "warn" },
  waiting: { text: "Waiting to run", tone: "" },
  failed: { text: "Failed", tone: "bad" },
};

function Item({ item, now, back }: { item: TodoItem; now: Date; back: string }) {
  const tag = item.kind === "exception" && item.blocking === false ? { text: "Notice", tone: "warn" } : TAGS[item.kind];
  return (
    <li className="card item">
      <div className="what">
        <div className="ctx">{item.context}</div>
        <div className="title">{item.title}</div>
        {item.detail ? <div className="detail">{item.detail}</div> : null}
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <span className={`tag ${tag.tone}`}>{tag.text}</span>
        <small className="muted">{when(item.at, now)}</small>
        {item.actionId && item.status ? <DecisionButtons actionId={item.actionId} status={item.status} executable={item.executable} back={back} /> : null}
        {item.scanHitId ? (
          <form action={actUrl("clearFinding")} method="post">
            <input type="hidden" name="id" value={item.scanHitId} />
            <input type="hidden" name="back" value={back} />
            <button type="submit" className="btn">Clear</button>
          </form>
        ) : null}
        <a className="btn" href={item.href}>{item.kind === "exception" ? "Resolve" : item.actionId ? "History" : "Open"}</a>
      </div>
    </li>
  );
}

/** "Needs you", then "Also happening" (approved moves waiting for an executor, recent failures). */
export function TodoList({ needsYou, fyi, emptyText, back }: { needsYou: TodoItem[]; fyi: TodoItem[]; emptyText: string; back: string }) {
  const now = new Date();
  return (
    <div className="stack" style={{ gap: 20 }}>
      <section aria-labelledby="needs" className="stack-sm">
        <h2 id="needs" className="eyebrow">Needs you · {needsYou.length}</h2>
        {needsYou.length === 0 ? <p className="empty">{emptyText}</p> : (
          <ul className="cards-list">
            {needsYou.map((i) => <Item key={i.key} item={i} now={now} back={back} />)}
          </ul>
        )}
      </section>
      {fyi.length > 0 ? (
        <section aria-labelledby="fyi" className="stack-sm">
          <h2 id="fyi" className="eyebrow">Also happening · {fyi.length}</h2>
          <ul className="cards-list">
            {fyi.map((i) => <Item key={i.key} item={i} now={now} back={back} />)}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
