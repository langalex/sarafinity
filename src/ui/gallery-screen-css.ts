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
  touch-action: manipulation;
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
.gallery-card-title {
  margin: 0 0 4px;
  font-size: 17px;
  line-height: 1.25;
  overflow-wrap: anywhere;
}
.gallery-dates {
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
  touch-action: manipulation;
}
.gallery-actions .gallery-open {
  flex: 1;
  background: #EFEAE0;
  font-weight: 600;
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
.gallery-empty {
  grid-column: 1 / -1;
  padding: 48px 16px;
  text-align: center;
  color: #5A554C;
}
`;
