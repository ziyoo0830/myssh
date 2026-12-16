import React, { useEffect, useRef } from 'react';
import Icon from '../Icon.jsx';

/*
 * Shared dialog chrome (overlay + title + body + footer).
 *
 * Keyboard/backdrop behaviour:
 *  - Escape closes the topmost dialog with the caller-provided reason.
 *  - Only the topmost dialog reacts to Escape / backdrop clicks, so a confirm
 *    raised from inside another dialog behaves (the outer one is not closed).
 *  - Clicking the backdrop closes only when `onBackdrop` is supplied; form
 *    dialogs do not pass it and therefore ignore backdrop clicks.
 *  - When `onSubmit` is supplied the dialog body lives in a <form>, so Enter
 *    in a single-line input submits it.
 */
const depthStack = [];

export default function DialogShell({
  title,
  width = 540,
  onClose,
  closeReason,
  onBackdrop,
  onSubmit,
  footer,
  children,
}) {
  const depth = useRef(0);

  // The close callback may be recreated on every render; keep the latest one
  // reachable from the stable document-level listener.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const reasonRef = useRef(closeReason);
  reasonRef.current = closeReason;
  const backdropRef = useRef(onBackdrop);
  backdropRef.current = onBackdrop;

  useEffect(() => {
    const token = {};
    depthStack.push(token);
    depth.current = depthStack.length;

    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (depthStack[depthStack.length - 1] !== token) return;
      event.stopPropagation();
      closeRef.current(reasonRef.current);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const idx = depthStack.indexOf(token);
      if (idx >= 0) depthStack.splice(idx, 1);
    };
    // The listener is installed once per mounted dialog; the latest callbacks
    // are read through refs, so an empty dependency list is intentional.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onBackdropMouseDown = (event) => {
    if (event.target !== event.currentTarget) return;
    if (depth.current !== depthStack.length) return;
    if (typeof backdropRef.current === 'function') backdropRef.current();
  };

  const body = (
    <div
      className="dialog sheet"
      role="dialog"
      aria-label={title}
      style={{ width, maxWidth: '94vw' }}
    >
      <div className="dialog-title">
        <span className="dialog-title-text">{title}</span>
        <button
          type="button"
          className="dlg-close"
          title="关闭"
          aria-label="关闭"
          onClick={() => closeRef.current(reasonRef.current)}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialog-body">{children}</div>
      {footer ? <div className="dialog-footer">{footer}</div> : null}
    </div>
  );

  return (
    <div className="overlay" onMouseDown={onBackdropMouseDown}>
      {typeof onSubmit === 'function' ? (
        <form
          className="dialog-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {body}
        </form>
      ) : (
        body
      )}
    </div>
  );
}
