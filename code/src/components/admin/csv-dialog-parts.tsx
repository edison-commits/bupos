"use client";

/** Pieces shared by the dialogs that read a product file. */
import { useState } from "react";
import type { ImportProblem } from "@/lib/catalog/product-csv";

export const isCsvFile = (file: File) => /\.csv$/i.test(file.name);
export const NOT_A_CSV = "This is not a CSV file. In Excel, choose File, Save As, then CSV UTF-8, and pick that file here.";

export const TONE = {
  success: "bg-emerald-50 border-emerald-200 text-emerald-900",
  warning: "bg-amber-50 border-amber-200 text-amber-900",
  error: "bg-red-50 border-red-200 text-red-800",
} as const;

export function ProblemList({ title, problems }: { title: string; problems: ImportProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
      <p className="text-sm font-semibold text-amber-900">{title}</p>
      <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-amber-900">
        {problems.map((p, i) => (
          <li key={`${p.row}-${i}`}>Row {p.row}, {p.name}: {p.message}</li>
        ))}
      </ul>
    </div>
  );
}

export function CsvFilePicker({ fileName, onFile }: { fileName: string | null; onFile: (file: File) => void }) {
  const [dragOver, setDragOver] = useState(false);
  return (
    <label
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file) onFile(file);
      }}
      className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 transition-colors focus-within:border-emerald-500 ${
        dragOver ? "border-emerald-500 bg-emerald-50" : "border-gray-300 hover:border-emerald-400 hover:bg-gray-50"
      }`}
    >
      <span className="text-base font-semibold text-gray-700">
        {fileName ? `Selected: ${fileName}` : "Drop your CSV file here, or click to browse"}
      </span>
      <input
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        aria-label="CSV file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Cleared so the same file can be picked again after a fix.
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}
