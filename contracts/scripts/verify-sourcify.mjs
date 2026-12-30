import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD_INFO_DIR = path.resolve(__dirname, "../artifacts/build-info");

function loadBuildInfoFor(sourcePath, contractName) {
  const files = fs.readdirSync(BUILD_INFO_DIR).filter((f) => f.endsWith(".json"));
  for (const file of files) {
    const info = JSON.parse(fs.readFileSync(path.join(BUILD_INFO_DIR, file), "utf8"));
    if (info.output?.contracts?.[sourcePath]?.[contractName]) {
      return info;
    }
  }
  throw new Error(`Build info not found for ${sourcePath}:${contractName}`);
}

export async function verifyOnSourcify({ chainId = 97, address, sourcePath, contractName }) {
  const info = loadBuildInfoFor(sourcePath, contractName);
  const fullVersion = info.solcLongVersion.startsWith("v")
    ? info.solcLongVersion
    : `v${info.solcLongVersion}`;

  const payload = {
    stdJsonInput: info.input,
    compilerVersion: fullVersion,
    contractIdentifier: `${sourcePath}:${contractName}`,
  };

  const url = `https://sourcify.dev/server/v2/verify/${chainId}/${address}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }

  // Wait briefly if verification queued, then read back canonical v2 status
  if (json.verificationId) {
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 2500));
      const poll = await fetch(`https://sourcify.dev/server/v2/verify/${json.verificationId}`);
      const pj = await poll.json();
      if (pj.isJobCompleted) break;
    }
  }

  const checkRes = await fetch(`https://sourcify.dev/server/v2/contract/${chainId}/${address}`);
  const checkJson = await checkRes.json();
  return { submitStatus: res.status, submit: json, verified: checkJson };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const proofsPath = path.resolve(__dirname, "../../proofs/chain97-proofs.json");
  if (!fs.existsSync(proofsPath)) {
    console.error("Missing proofs/chain97-proofs.json. Run deploy-and-prove-chain97.mjs first.");
    process.exit(1);
  }
  const proofs = JSON.parse(fs.readFileSync(proofsPath, "utf8"));
  const targets = [
    { name: "ConfidentialFlapUSD", address: proofs.contracts.cFlapUsd, sourcePath: "src/ConfidentialFlapUSD.sol" },
    { name: "ConfidentialWBNB", address: proofs.contracts.cWbnb, sourcePath: "src/ConfidentialWBNB.sol" },
    { name: "PariPassuVaultFactory", address: proofs.contracts.factory, sourcePath: "src/PariPassuVaultFactory.sol" },
    { name: "PariPassuVault", address: proofs.contracts.vaultImplementation, sourcePath: "src/PariPassuVault.sol" },
  ];

  const results = {};
  for (const t of targets) {
    console.log(`Verifying ${t.name} (${t.address}) on Sourcify Chain 97...`);
    const out = await verifyOnSourcify({
      chainId: 97,
      address: t.address,
      sourcePath: t.sourcePath,
      contractName: t.name,
    });
    console.log(`  -> match=${out.verified.match} creation=${out.verified.creationMatch} runtime=${out.verified.runtimeMatch}`);
    results[t.name] = {
      address: t.address,
      match: out.verified.match,
      creationMatch: out.verified.creationMatch,
      runtimeMatch: out.verified.runtimeMatch,
    };
  }
  proofs.sourcify = results;
  fs.writeFileSync(proofsPath, JSON.stringify(proofs, null, 2) + "\n");
  console.log("Updated proofs/chain97-proofs.json with Sourcify results.");
}
