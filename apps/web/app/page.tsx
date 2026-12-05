// The front door. There is nothing to sign in to here: Leppy is a text
// thread, and a board is opened from a link Leppy texts.
export default function Home() {
  return (
    <div className="landing">
      <main>
        <img className="me" src="/leppy-avatar.jpg" alt="" width={120} height={120} />
        <h1>Leppy</h1>
        <p>FreshyMart&rsquo;s operations assistant lives in your texts. No app, no login. When an answer is wider than a text, Leppy sends you a link to your board.</p>
        <a className="btn primary" href="/board">Open my board</a>
        <a className="btn" href="/samples">Sample files to text Leppy</a>
      </main>
    </div>
  );
}
