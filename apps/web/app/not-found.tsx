/** A page or league that does not exist. */
export default function NotFound() {
  return (
    <main className="wrap stack-sm">
      <h1 className="disp" style={{ fontSize: 34 }}>Not here</h1>
      <p className="ink2">There is no such page or league. <a href="/">Back to Home</a>.</p>
    </main>
  );
}
