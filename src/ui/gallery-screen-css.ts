/**
 * Gallery styles, injected once and scoped by class name so they cannot restyle
 * the drawing chrome.
 */

export const GALLERY_CSS = `
.gallery-screen {
  position: fixed;
  inset: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: #F3F1EC;
  color: #1A1A1A;
  font: 16px/1.45 system-ui, -apple-system, sans-serif;
  padding: calc(20px + env(safe-area-inset-top, 0px)) calc(20px + env(safe-area-inset-right, 0px))
    calc(32px + env(safe-area-inset-bottom, 0px)) calc(20px + env(safe-area-inset-left, 0px));
  box-sizing: border-box;
  touch-action: pan-x pan-y;
}
.gallery-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  max-width: 1200px;
  margin: 0 auto 20px;
}
.gallery-title {
  margin: 0;
  font-size: 28px;
  line-height: 1.2;
}
.gallery-new {
  min-height: 48px;
  min-width: 48px;
  padding: 0 20px;
  border: 0;
  border-radius: 14px;
  background: #1A1A1A;
  color: #FFFFFF;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  touch-action: pan-x pan-y;
}
.gallery-screen button:focus-visible {
  outline: 3px solid #2F6FED;
  outline-offset: 3px;
}
.gallery-status {
  max-width: 1200px;
  margin: 0 auto 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: #FFF3CD;
  color: #5C4300;
  min-height: 20px;
}
.gallery-status:empty {
  display: none;
}
.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(248px, 1fr));
  gap: 16px;
  max-width: 1200px;
  margin: 0 auto;
  padding: 0;
  list-style: none;
}
.gallery-card {
  display: flex;
  flex-direction: column;
  background: #FFFFFF;
  border: 1px solid #D8D3C8;
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.06);
}
.gallery-preview-button {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: #FFFFFF;
  color: inherit;
  font: inherit;
  cursor: pointer;
  touch-action: pan-x pan-y;
}
.gallery-preview-button:not(:disabled):hover {
  background: #FAF8F3;
}
.gallery-preview-button:disabled {
  cursor: default;
}
.gallery-preview {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: contain;
  background: #FFFFFF;
  border-bottom: 1px solid #E7E2D8;
}
.gallery-preview-empty {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 4 / 3;
  background: #FAF8F3;
  color: #6B665C;
  font-size: 14px;
  border-bottom: 1px solid #E7E2D8;
}
.gallery-meta {
  padding: 12px 14px 8px;
}
.gallery-dates {
  display: flex;
  flex-direction: column;
  margin: 0;
  color: #5A554C;
  font-size: 13px;
}
.gallery-actions {
  display: flex;
  gap: 8px;
  padding: 8px 14px 14px;
  margin-top: auto;
}
.gallery-actions button {
  min-height: 48px;
  min-width: 48px;
  padding: 0 14px;
  border-radius: 12px;
  border: 1px solid #CFC9BC;
  background: #FFFFFF;
  color: #1A1A1A;
  font: inherit;
  cursor: pointer;
  touch-action: pan-x pan-y;
}
.gallery-actions .gallery-delete {
  color: #9B1C1C;
  border-color: #E3B4B4;
}
.gallery-actions .gallery-confirm {
  flex: 1;
  background: #9B1C1C;
  border-color: #9B1C1C;
  color: #FFFFFF;
  font-weight: 600;
}
.gallery-confirm-dialog {
  width: min(420px, calc(100vw - 32px));
  padding: 22px;
  border: 1px solid #D8D3C8;
  border-radius: 18px;
  background: #FFFFFF;
  color: #1A1A1A;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.25);
  box-sizing: border-box;
  font: 16px/1.45 system-ui, -apple-system, sans-serif;
}
.gallery-confirm-dialog::backdrop {
  background: rgba(26, 26, 26, 0.45);
}
.gallery-confirm-heading {
  margin: 0 0 8px;
  font-size: 20px;
  line-height: 1.25;
}
.gallery-confirm-message {
  margin: 0 0 20px;
  color: #5A554C;
}
.gallery-confirm-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.gallery-confirm-actions button {
  min-height: 48px;
  min-width: 48px;
  padding: 0 16px;
  border: 1px solid #CFC9BC;
  border-radius: 12px;
  background: #FFFFFF;
  color: #1A1A1A;
  font: inherit;
  cursor: pointer;
  touch-action: pan-x pan-y;
}
.gallery-confirm-actions .gallery-dialog-confirm {
  border-color: #9B1C1C;
  background: #9B1C1C;
  color: #FFFFFF;
  font-weight: 600;
}
.gallery-confirm-dialog button:focus-visible {
  outline: 3px solid #2F6FED;
  outline-offset: 3px;
}
.gallery-empty {
  grid-column: 1 / -1;
  padding: 48px 16px;
  text-align: center;
  color: #5A554C;
}
`;
