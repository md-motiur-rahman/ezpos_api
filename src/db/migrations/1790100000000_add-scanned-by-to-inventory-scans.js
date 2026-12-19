export const shorthands = undefined;

/**
 * Who made each food-safety scan, for the opened log. A snapshot of the
 * person's name at scan time (owner or staff), not a foreign key: the log
 * must keep saying who it was after a rename or after they leave. Null on
 * scans made before this existed.
 */
export const up = (pgm) => {
  pgm.addColumn('inventory_item_scans', { scanned_by_name: { type: 'text' } });
};

export const down = (pgm) => {
  pgm.dropColumn('inventory_item_scans', 'scanned_by_name');
};
