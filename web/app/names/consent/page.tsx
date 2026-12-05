import { getAddress, isAddress, zeroAddress } from "viem";
import styles from "../../apply/apply.module.css";
import ConsentForm from "./ConsentForm";

export default async function NestedNameConsent({
  searchParams,
}: {
  searchParams: Promise<{ account?: string | string[] }>;
}) {
  const { account } = await searchParams;
  const initial = typeof account === "string" && isAddress(account) && getAddress(account) !== zeroAddress
    ? getAddress(account)
    : undefined;
  return (
    <div className={styles.surface}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">Heirloan</a>
        <nav aria-label="Main">
          <a href="/">Credit tree</a>
          <a href="/books">Books</a>
          <a href="/apply">Apply</a>
          <a href="/manage">Manage</a>
          <a href="/names" aria-current="page">Names</a>
        </nav>
        <span className={styles.network}>Hedera testnet</span>
      </header>
      <main className={styles.main} id="main" tabIndex={-1}>
        <div className={styles.heading}>
          <h1>Nested ENS name consent</h1>
          <p>Hedera operating account · Sepolia name</p>
        </div>
        <ConsentForm initialAccount={initial} />
        <footer className={styles.footer}>
          <a href="/names">Back to the ENS name register</a>
          <span>Hedera testnet and Sepolia</span>
        </footer>
      </main>
    </div>
  );
}
