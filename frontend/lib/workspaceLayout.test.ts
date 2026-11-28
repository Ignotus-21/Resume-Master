import { describe, it, expect } from 'vitest';
import {
  railOpenByDefault, workspacePageHeight, RAIL_OPEN_MIN_WIDTH, RAIL_CLOSED_QUERY, MIN_WORKSPACE_PAGE_HEIGHT,
} from './workspaceLayout';

describe('railOpenByDefault', () => {
  it.each([[1024, false], [1280, false], [1366, false], [1440, false], [1535, false], [1536, true], [1920, true]])(
    'at %i px wide the rail starts open: %s', (width, open) => {
      expect(railOpenByDefault(width)).toBe(open);
    }
  );

  it('the media query matches exactly the widths where the rail starts closed', () => {
    expect(RAIL_CLOSED_QUERY).toBe(`(max-width: ${RAIL_OPEN_MIN_WIDTH - 1}px)`);
  });
});

describe('workspacePageHeight', () => {
  it('is the window height minus the distance from the top', () => {
    expect(workspacePageHeight(800, 89)).toBe(711);
  });
  it('shrinks when the email banner pushes the page down', () => {
    expect(workspacePageHeight(800, 89 + 44)).toBe(667);
  });
  it('never goes below the minimum usable height', () => {
    expect(workspacePageHeight(400, 89)).toBe(MIN_WORKSPACE_PAGE_HEIGHT);
    expect(workspacePageHeight(0, 0)).toBe(MIN_WORKSPACE_PAGE_HEIGHT);
  });
  it('ignores a negative top and rounds down to whole pixels', () => {
    expect(workspacePageHeight(800, -20)).toBe(800);
    expect(workspacePageHeight(800.9, 89.2)).toBe(711);
  });
});
