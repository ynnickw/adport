'use client';

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main className="auth-page">
          <section className="auth-card">
            <div className="auth-bar">
              <div className="traffic" aria-hidden="true"><i /><i /><i /></div>
              <span>adport<span className="wordmark-dot">.</span> · error</span>
            </div>
            <div className="auth-body">
              <h1>Something went wrong</h1>
              <p>We couldn’t confirm the outcome. If you submitted a change, check the ad platform before trying again.</p>
              <button className="button full" onClick={reset}>Reload view</button>
            </div>
          </section>
        </main>
      </body>
    </html>
  );
}
