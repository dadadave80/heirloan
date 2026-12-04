import unittest
from S5Names import catalog, check_tx


class ENSChecks(unittest.TestCase):
    def test_only_accepts_bound_zero_value_calldata(self):
        tx = {"to": "0xabc", "data": "0xaabbccdd", "value": "0"}
        self.assertEqual(check_tx(tx, "0xABC"), tx["data"])
        for changes in ({"to": "0xdef"}, {"value": "1"}, {"data": "0x"}):
            with self.assertRaises(ValueError):
                check_tx(tx | changes, "0xabc")

    def test_catalog_requires_complete_consistent_sepolia_rows(self):
        names = ("ETHRegistrar", "ETHRegistry", "MockUSDC", "VerifiableFactory", "UpgradableUniversalResolverProxy")
        def row(name, revision):
            return (f'<tr><td><a href="https://github.com/ensdomains/contracts-v2/blob/{revision}/contracts/'
                    f'deployments/sepolia/{name}.json">ABI</a></td><td>0x{"1"*40}</td></tr>')
        html = "".join(row(name, "a"*40) for name in names)
        contracts, rev = catalog(html)
        self.assertEqual(set(contracts), set(names))
        self.assertEqual(rev, "a"*40)
        for invalid in ("", html.replace("a"*40, "b"*40, 1), html+html):
            with self.assertRaises(ValueError):
                catalog(invalid)


if __name__ == "__main__":
    unittest.main()
