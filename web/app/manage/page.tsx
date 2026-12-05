import Link from "next/link";
import applyStyles from "../apply/apply.module.css";
import styles from "./manage.module.css";
import Sponsorship from "./Sponsorship";
import Offers from "./Offers";
import Funding from "./Funding";
import Vault from "./Vault";
import AdminPolicy from "./AdminPolicy";
import AdminRoles from "./AdminRoles";
import AdminLoans from "./AdminLoans";
import AdminUpgrade from "./AdminUpgrade";
import { ManageWallet } from "./Wallet";

const sections = [
  ["sponsorship", "Sponsorship"],
  ["offers", "Offers"],
  ["funding", "Funding & refunds"],
  ["vault", "Vault"],
  ["admin", "Admin"],
] as const;
const administration = [
  ["policy", "Policy and seeds"],
  ["roles", "Roles"],
  ["loans", "Loan schedules"],
  ["upgrade", "Diamond upgrade"],
] as const;

export default async function Manage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; borrower?: string; application?: string; offer?: string; section?: string; loan?: string }>;
}) {
  const params = await searchParams;
  const tab = sections.find(([id]) => id === params.tab)?.[0] ?? "sponsorship";
  const section = administration.find(([id]) => id === params.section)?.[0] ?? "policy";
  return (
    <div className={applyStyles.surface}>
      <header className={applyStyles.header}>
        <a className={applyStyles.brand} href="/">Heirloan</a>
        <nav aria-label="Main">
          <a href="/">Credit tree</a>
          <a href="/books">Books</a>
          <a href="/apply">Apply</a>
          <a href="/manage" aria-current="page">Manage</a>
        </nav>
        <span className={applyStyles.network}>Hedera testnet</span>
      </header>
      <main className={applyStyles.main} id="main" tabIndex={-1}>
        <div className={applyStyles.heading}>
          <h1>Manage credit</h1>
        </div>
        <ManageWallet>
          <nav className={styles.tabs} aria-label="Management sections">
            {sections.map(([id, label]) => (
              <Link key={id} href={"/manage?tab=" + id} aria-current={tab === id ? "page" : undefined}>
                {label}
              </Link>
            ))}
          </nav>
          {tab === "sponsorship" && <Sponsorship />}
          {tab === "offers" && <Offers
            initialBorrower={typeof params.borrower === "string" ? params.borrower : undefined}
            initialApplicationId={typeof params.application === "string" ? params.application : undefined}
          />}
          {tab === "funding" && <Funding initialOffer={typeof params.offer === "string" ? params.offer : undefined} />}
          {tab === "vault" && <Vault />}
          {tab === "admin" && <>
            <nav className={styles.adminNav} aria-label="Admin sections">
              {administration.map(([id, label]) => (
                <Link key={id} href={"/manage?tab=admin&section=" + id} aria-current={section === id ? "page" : undefined}>
                  {label}
                </Link>
              ))}
            </nav>
            {section === "policy" && <AdminPolicy />}
            {section === "roles" && <AdminRoles />}
            {section === "loans" && <AdminLoans initialLoan={typeof params.loan === "string" ? params.loan : undefined} />}
            {section === "upgrade" && <AdminUpgrade />}
          </>}
        </ManageWallet>
        <footer className={applyStyles.footer}>
          <a href="/borrow">Find an offer or loan</a>
          <span>Unaudited · Hedera testnet only</span>
        </footer>
      </main>
    </div>
  );
}
