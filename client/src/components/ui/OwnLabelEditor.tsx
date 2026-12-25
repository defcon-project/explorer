import { useId, useRef, useState, type FormEvent } from 'react';
import { HiOutlineArrowDownTray, HiOutlineArrowUpTray, HiOutlineTag } from 'react-icons/hi2';
import { formatNumber } from '../../utils/formatters';
import {
  addLabelsFrom,
  canBeNamed,
  labelsAreKept,
  labelsFile,
  MAX_FILE_BYTES,
  MAX_LABEL_LENGTH,
  MAX_LABELS,
  setLabel,
  useOwnLabels,
} from '../../utils/ownLabels';
import OwnLabel from './OwnLabel';
import './OwnLabel.css';

const labelCount = (count: number) => `${formatNumber(count)} label${count === 1 ? '' : 's'}`;

function saveFile(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'deftrack-labels.json';
  link.click();
  // The browser reads the file after the click.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The text of a file; empty when it cannot be read, or is not in UTF-8: its letters would come out wrong. */
async function readText(file: File): Promise<string> {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return '';
  }
}

interface OwnLabelEditorProps {
  id: string;
  what: 'address' | 'masternode';
}

/**
 * The visitor's own name for the address or masternode a page is about, with a small form to change
 * it, and to save all names to a file or load them from one. Nothing for a mistyped address: a name
 * for it would name nothing.
 */
export default function OwnLabelEditor({ id, what }: OwnLabelEditorProps) {
  return canBeNamed(id, what) ? <Editor id={id} what={what} /> : null;
}

function Editor({ id, what }: OwnLabelEditorProps) {
  const { labels, labelOf, persistent } = useOwnLabels();
  const label = labelOf(id);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  // As long as nothing else is typed, the field follows the label: a file or another tab may change it.
  const [filled, setFilled] = useState('');
  if (open && filled !== (label ?? '')) {
    if (text === filled) setText(label ?? '');
    setFilled(label ?? '');
  }
  const [notice, setNotice] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const formId = useId();

  const toggle = () => {
    setText(label ?? '');
    setFilled(label ?? '');
    setNotice('');
    setOpen(!open);
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const save = (value: string) => {
    if (setLabel(id, value) === 'full') {
      setNotice(`All ${formatNumber(MAX_LABELS)} labels are in use. Remove one first.`);
      return;
    }
    // The browser refused to save just now: the form stays, and says what that means.
    if (persistent && !labelsAreKept()) {
      setNotice('The browser did not save this change: it lasts only until the page is reloaded or closed.');
      return;
    }
    close();
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    save(text);
  };
  const load = async (file: File | undefined) => {
    if (!file) return;
    const result = file.size <= MAX_FILE_BYTES ? addLabelsFrom(await readText(file)) : null;
    if (!result) {
      setNotice('This is not a file of saved labels. Nothing was changed.');
      return;
    }
    const loaded = result.added > 0 || result.left > 0 ? `Loaded ${labelCount(result.added)}.` : 'Every label of this file was here already.';
    setNotice(`${loaded}${result.left > 0 ? ` ${labelCount(result.left)} did not fit: at most ${formatNumber(MAX_LABELS)} are kept.` : ''}`);
  };

  return (
    <div className="own-label-editor">
      <OwnLabel id={id} />
      <button ref={button} type="button" className="own-label-toggle" aria-expanded={open} aria-controls={formId} onClick={toggle}>
        <HiOutlineTag aria-hidden="true" /> {label ? 'Edit label' : 'Add a label'}
      </button>
      <form
        id={formId}
        className="own-label-form"
        hidden={!open}
        onSubmit={onSubmit}
        onKeyDown={(event) => {
          if (event.key === 'Escape') close();
        }}
      >
        {open && (
          <>
            <div className="own-label-line">
              <input
                type="text"
                value={text}
                maxLength={MAX_LABEL_LENGTH}
                placeholder={what === 'address' ? 'For example: Cold wallet' : 'For example: Node 3'}
                aria-label={`Your label for this ${what}`}
                dir="auto"
                autoComplete="off"
                autoFocus
                onChange={(event) => setText(event.target.value)}
              />
              <button type="submit" className="btn btn-sm">Save</button>
              {label && (
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => save('')}>Remove</button>
              )}
              <button type="button" className="btn btn-sm btn-secondary" onClick={close}>Cancel</button>
            </div>
            <p className="own-label-note">
              Only you see your labels: they are kept in this browser and never sent to the site.{' '}
              {persistent
                ? `${formatNumber(labels.size)} of ${formatNumber(MAX_LABELS)} are in use.`
                : 'This browser does not allow saving here, so they last only until the page is reloaded or closed.'}
            </p>
            <div className="own-label-line">
              {labels.size > 0 && (
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => saveFile(labelsFile(labels))}>
                  <HiOutlineArrowDownTray aria-hidden="true" /> Save all to a file
                </button>
              )}
              <label className="btn btn-sm btn-secondary own-label-load">
                <HiOutlineArrowUpTray aria-hidden="true" /> Load from a file
                <input
                  type="file"
                  accept="application/json,.json"
                  className="sr-only"
                  onChange={(event) => {
                    void load(event.target.files?.[0]);
                    // The same file can be chosen again.
                    event.target.value = '';
                  }}
                />
              </label>
            </div>
          </>
        )}
        <p className="own-label-note own-label-notice" role="status">{notice}</p>
      </form>
    </div>
  );
}
