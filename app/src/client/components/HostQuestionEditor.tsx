import React, { useState } from "react";
import { parseAndValidateQuestions } from "../../shared/validation.js";

interface HostQuestionEditorProps {
  onClose: () => void;
  onApply: (rawJson: string, bankName?: string) => void;
  onReset: () => void;
  hasUploadedBank: boolean;
}

export const HostQuestionEditor: React.FC<HostQuestionEditorProps> = ({
  onClose,
  onApply,
  onReset,
  hasUploadedBank,
}) => {
  const [bankName, setBankName] = useState("Custom Party Pack");
  const [rawJson, setRawJson] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [validCount, setValidCount] = useState<number | null>(null);

  const validateDraft = (text: string) => {
    setRawJson(text);
    if (text.trim().length === 0) {
      setErrors([]);
      setValidCount(null);
      return;
    }
    const result = parseAndValidateQuestions(text);
    if (result.ok) {
      setErrors([]);
      setValidCount(result.questions.length);
    } else {
      setErrors(result.errors);
      setValidCount(null);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const baseName = file.name.replace(/\.json$/i, "").replace(/[-_]+/g, " ").trim();
    if (baseName) {
      setBankName(baseName.replace(/\b\w/g, (c) => c.toUpperCase()));
    }
    const text = await file.text();
    validateDraft(text);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const result = parseAndValidateQuestions(rawJson);
    if (!result.ok) {
      setErrors(result.errors);
      setValidCount(null);
      return;
    }
    onApply(rawJson, bankName.trim() || "Uploaded Questions");
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Load Questions JSON">
      <div className="modal-card">
        <div className="modal-header">
          <h2>Load Custom Questions</h2>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>

        <p className="modal-hint">
          Upload a <code>.json</code> file or paste a JSON array below. Questions stay in memory only and are never saved to disk.
        </p>

        <form onSubmit={handleSubmit} className="modal-form">
          <div className="field-row">
            <label className="field-label" htmlFor="bank-name-input">
              Bank Name
            </label>
            <input
              id="bank-name-input"
              type="text"
              className="text-input"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="e.g. Office Slack Quotes"
              maxLength={48}
            />
          </div>

          <div className="field-row">
            <label className="field-label" htmlFor="question-file-input">
              Upload JSON File
            </label>
            <input
              id="question-file-input"
              type="file"
              accept=".json,application/json"
              className="file-input"
              onChange={handleFileChange}
            />
          </div>

          <div className="field-row">
            <label className="field-label" htmlFor="question-json-textarea">
              Or Paste Questions JSON
            </label>
            <textarea
              id="question-json-textarea"
              className="json-textarea"
              rows={9}
              value={rawJson}
              onChange={(e) => validateDraft(e.target.value)}
              placeholder={`[\n  {\n    "id": "q1",\n    "type": "choice",\n    "prompt": "Who said ...?",\n    "choices": ["A", "B", "C", "D", "E", "F"],\n    "answer": "A",\n    "reveal_note": "Optional backstory"\n  }\n]`}
            />
          </div>

          {validCount !== null && (
            <div className="alert alert-success">
              Valid question bank: {validCount} question{validCount === 1 ? "" : "s"} ready to load.
            </div>
          )}

          {errors.length > 0 && (
            <div className="alert alert-error">
              <strong>Validation errors:</strong>
              <ul>
                {errors.slice(0, 8).map((err, idx) => (
                  <li key={idx}>{err}</li>
                ))}
                {errors.length > 8 && <li>...and {errors.length - 8} more</li>}
              </ul>
            </div>
          )}

          <div className="modal-actions">
            {hasUploadedBank && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  onReset();
                  onClose();
                }}
              >
                Reset to Default Banks
              </button>
            )}
            <button
              type="submit"
              className="btn btn-gold"
              disabled={validCount === null}
            >
              Load Questions
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
