/** The narrowest window that holds two panes: an iPad mini held upright (744 points). Under it, one column. */
export const SPLIT_FROM = 744;

/** The conversations' pane. */
export const SIDE_WIDTH = 344;

/** Whether a window this wide holds the two panes. */
export const splits = (width: number) => width >= SPLIT_FROM;
