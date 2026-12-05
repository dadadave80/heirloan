import ApplyForm from "./ApplyForm";
import styles from "./apply.module.css";

export default async function Apply({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const { id } = await searchParams;
  const initialId = typeof id === "string" && /^0x[0-9a-f]{64}$/i.test(id)
    ? id.toLowerCase()
    : "";
  return (
    <div className={styles.surface}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">Heirloan</a>
        <nav aria-label="Main">
          <a href="/">Credit tree</a>
          <a href="/books">Books</a>
          <a href="/apply" aria-current="page">Apply</a>
          <a href="/manage">Manage</a>
        </nav>
        <span className={styles.network}>Hedera testnet</span>
      </header>
      <main className={styles.main} id="main" tabIndex={-1}>
        <div className={styles.heading}>
          <h1>Apply for credit</h1>
          <p>Two-hour term · 0.001 test USDC assessment fee<br />The fee buys an assessment from seed.heirloan.eth.</p>
        </div>
        <ApplyForm initialId={initialId} />
        <footer className={styles.footer}>
          <a href="/borrow">View an offer or manage a loan</a>
          <a href="https://github.com/dadadave80/heirloan/blob/main/docs/application-intake.md#outside-applicants">Use the application CLI</a>
          <span>Unaudited · Testnet USDC only</span>
        </footer>
      </main>
    </div>
  );
}
