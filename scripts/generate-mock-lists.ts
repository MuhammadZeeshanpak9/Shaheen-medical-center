import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const DATA_DIR = join(process.cwd(), "data");
const OUT_DIR = join(process.cwd(), "src/lib/data/mock/fixtures");

interface Spec {
  csv: string;
  idCol: string;
  nameCol: string;
  expectedCount: number;
  outFile: string;
}

const specs: Spec[] = [
  { csv: "HMS_Symptoms_Master.csv", idCol: "symptom_id", nameCol: "symptom_name", expectedCount: 422, outFile: "symptoms.json" },
  { csv: "HMS_Diagnoses_Master.csv", idCol: "diagnosis_id", nameCol: "diagnosis_name", expectedCount: 667, outFile: "diagnoses.json" },
  { csv: "HMS_Clinical_Signs_Master.csv", idCol: "sign_id", nameCol: "sign_name", expectedCount: 475, outFile: "clinical_signs.json" },
];

function parseCsv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => line.split(","));
}

mkdirSync(OUT_DIR, { recursive: true });

let failed = false;

for (const spec of specs) {
  const path = join(DATA_DIR, spec.csv);
  const text = readFileSync(path, "utf-8");
  const rows = parseCsv(text);
  const [header, ...dataRows] = rows;
  const idIdx = header.indexOf(spec.idCol);
  const nameIdx = header.indexOf(spec.nameCol);

  if (idIdx === -1 || nameIdx === -1) {
    console.error(`FAIL: ${spec.csv} missing expected columns ${spec.idCol}/${spec.nameCol}`);
    failed = true;
    continue;
  }

  if (dataRows.length !== spec.expectedCount) {
    console.error(`FAIL: ${spec.csv} has ${dataRows.length} rows, expected ${spec.expectedCount}`);
    failed = true;
    continue;
  }

  const items = dataRows.map((row) => ({
    id: row[idIdx],
    code: row[idIdx],
    name: row[nameIdx],
    isActive: true,
  }));

  writeFileSync(join(OUT_DIR, spec.outFile), JSON.stringify(items, null, 2) + "\n");
  console.log(`OK: ${spec.csv} -> ${spec.outFile} (${items.length} rows)`);
}

if (failed) {
  console.error("generate-mock-lists: one or more files failed validation.");
  process.exit(1);
}
