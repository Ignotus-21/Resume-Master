// Layout rules for the resume workspace, kept free of React so they can be
// unit-tested.

// The page content sits in a centred container that stays 1280 px wide until
// the window reaches 1536 px. Measured in Chrome: from 1280 to 1535 px the
// editor column is 426 px with the left rail open and 650 px with it closed;
// from 1536 px the container widens and the editor is 564 px with the rail
// open. 426 px is too narrow to type in, so below 1536 px the rail starts
// closed.
export const RAIL_OPEN_MIN_WIDTH = 1536;
export const RAIL_CLOSED_QUERY = `(max-width: ${RAIL_OPEN_MIN_WIDTH - 1}px)`;

/** Whether the left rail starts open for a window of this width. */
export function railOpenByDefault(windowWidth: number): boolean {
  return windowWidth >= RAIL_OPEN_MIN_WIDTH;
}

// Below this the workspace is not usable; the page scrolls instead.
export const MIN_WORKSPACE_PAGE_HEIGHT = 480;

/**
 * Height for the resumes page so that it ends at the bottom of the window:
 * the window height minus the page's distance from the top of the document
 * (navbar, the email banner when shown, container padding). A fixed
 * subtraction is wrong because that distance varies.
 */
export function workspacePageHeight(windowHeight: number, pageTop: number): number {
  const height = Math.floor(windowHeight - Math.max(0, pageTop));
  return Math.max(MIN_WORKSPACE_PAGE_HEIGHT, height);
}
