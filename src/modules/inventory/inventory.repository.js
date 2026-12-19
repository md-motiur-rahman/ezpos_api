import { query } from '../../db/pool.js';
import { buildUpdateSet, detachRelationship } from '../../utils/sql.js';

const COLUMNS = `id, shop_id, name, unit, quantity_on_hand, low_stock_threshold,
                 shelf_life_days, shelf_life_opened_days, sku, created_at, updated_at`;

// `db` is a transaction client when the caller needs the write to commit
// together with the stock item's recipe ingredient (stockIngredient.service.js).
export async function createItem(
  shopId,
  { name, unit, quantityOnHand, lowStockThreshold, shelfLifeDays, shelfLifeOpenedDays, sku },
  db = { query }
) {
  const { rows } = await db.query(
    `INSERT INTO inventory_items
       (shop_id, name, unit, quantity_on_hand, low_stock_threshold,
        shelf_life_days, shelf_life_opened_days, sku)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${COLUMNS}`,
    [
      shopId,
      name,
      unit,
      quantityOnHand ?? 0,
      lowStockThreshold ?? null,
      shelfLifeDays ?? null,
      shelfLifeOpenedDays ?? null,
      sku ?? null,
    ]
  );
  return rows[0];
}

/**
 * lowStockOnly filters in SQL (not fetch-then-filter in JS) - a plain WHERE
 * clause addition, not the kind of aggregation that benefited from being
 * pushed to Postgres in 6.5's allergen union; here it's simpler to just not
 * fetch rows the caller doesn't want.
 */
export async function listActiveItemsForShop(shopId, { lowStockOnly } = {}) {
  const lowStockClause = lowStockOnly
    ? 'AND low_stock_threshold IS NOT NULL AND quantity_on_hand <= low_stock_threshold'
    : '';
  const { rows } = await query(
    `SELECT ${COLUMNS} FROM inventory_items
     WHERE shop_id = $1 AND deleted_at IS NULL
       ${lowStockClause}
     ORDER BY name`,
    [shopId]
  );
  return rows;
}

export async function findActiveItemByIdForShop(id, shopId) {
  const { rows } = await query(
    `SELECT ${COLUMNS} FROM inventory_items
     WHERE id = $1 AND shop_id = $2 AND deleted_at IS NULL`,
    [id, shopId]
  );
  return rows[0] ?? null;
}

/**
 * Adds to quantity_on_hand and returns the updated row from the SAME
 * statement, so the response reflects exactly the write that happened - a
 * soft-delete landing afterwards can't turn a completed addition into a 404.
 * Returns null only if the item is not active in this shop at the moment of
 * the UPDATE, in which case nothing was changed.
 */
export async function addToItemQuantity(id, shopId, amount) {
  const { rows } = await query(
    `UPDATE inventory_items
     SET quantity_on_hand = quantity_on_hand + $3, updated_at = now()
     WHERE id = $1 AND shop_id = $2 AND deleted_at IS NULL
     RETURNING ${COLUMNS}`,
    [id, shopId, amount]
  );
  return rows[0] ?? null;
}

/** Used by 8.2's scan endpoint - the barcode-scan equivalent of findActiveItemByIdForShop. */
export async function findActiveItemBySkuForShop(sku, shopId) {
  const { rows } = await query(
    `SELECT ${COLUMNS} FROM inventory_items
     WHERE sku = $1 AND shop_id = $2 AND deleted_at IS NULL`,
    [sku, shopId]
  );
  return rows[0] ?? null;
}

export async function updateItem(id, data, db = { query }) {
  const fieldMap = {
    name: 'name',
    unit: 'unit',
    quantityOnHand: 'quantity_on_hand',
    lowStockThreshold: 'low_stock_threshold',
    shelfLifeDays: 'shelf_life_days',
    shelfLifeOpenedDays: 'shelf_life_opened_days',
    sku: 'sku',
  };
  const { clause, values } = buildUpdateSet(fieldMap, data);
  values.push(id);
  const { rows } = await db.query(
    `UPDATE inventory_items SET ${clause} WHERE id = $${values.length} RETURNING ${COLUMNS}`,
    values
  );
  return rows[0];
}

export async function softDeleteItem(id, db = { query }) {
  await db.query(`UPDATE inventory_items SET deleted_at = now(), updated_at = now() WHERE id = $1`, [id]);
}

// --- Item <-> supplier linking (7.4) ---

const SUPPLIER_LINK_COLUMNS = `id, inventory_item_id, supplier_id, is_default, created_at, updated_at`;

/**
 * Throws Postgres unique-violation (23505) if this supplier is already
 * attached to this item. If isDefault is true, unsets any existing default
 * for the item first, as a SEPARATE statement before the INSERT - not
 * combined into one CTE. Verified empirically that a same-statement CTE
 * swap can trip the partial unique index (inventory_item_suppliers_
 * one_default_per_item) mid-statement, since Postgres checks a unique
 * INDEX (unlike a deferrable CONSTRAINT, which can't express partial
 * uniqueness at all) per-row as it's written, not deferred to statement
 * end - even within a single WITH-clause statement.
 */
export async function attachSupplierToItem(itemId, supplierId, isDefault) {
  if (isDefault) {
    await query(
      `UPDATE inventory_item_suppliers SET is_default = false, updated_at = now()
       WHERE inventory_item_id = $1 AND is_default = true`,
      [itemId]
    );
  }
  const { rows } = await query(
    `INSERT INTO inventory_item_suppliers (inventory_item_id, supplier_id, is_default)
     VALUES ($1, $2, $3)
     RETURNING ${SUPPLIER_LINK_COLUMNS}`,
    [itemId, supplierId, isDefault ?? false]
  );
  return rows[0];
}

/** Makes this supplier the default for the item, unsetting any other default first. Returns null if not attached. */
export async function setSupplierAsDefaultForItem(itemId, supplierId) {
  await query(
    `UPDATE inventory_item_suppliers SET is_default = false, updated_at = now()
     WHERE inventory_item_id = $1 AND supplier_id != $2 AND is_default = true`,
    [itemId, supplierId]
  );
  const { rows } = await query(
    `UPDATE inventory_item_suppliers SET is_default = true, updated_at = now()
     WHERE inventory_item_id = $1 AND supplier_id = $2
     RETURNING ${SUPPLIER_LINK_COLUMNS}`,
    [itemId, supplierId]
  );
  return rows[0] ?? null;
}

/** Unsets this supplier as default, leaving the item with no default. Returns null if not attached. */
export async function unsetSupplierAsDefaultForItem(itemId, supplierId) {
  const { rows } = await query(
    `UPDATE inventory_item_suppliers SET is_default = false, updated_at = now()
     WHERE inventory_item_id = $1 AND supplier_id = $2
     RETURNING ${SUPPLIER_LINK_COLUMNS}`,
    [itemId, supplierId]
  );
  return rows[0] ?? null;
}

export async function detachSupplierFromItem(itemId, supplierId) {
  return detachRelationship(
    'inventory_item_suppliers',
    'inventory_item_id',
    itemId,
    'supplier_id',
    supplierId
  );
}

/** Each row is the supplier's own fields plus whether it's this item's default. */
export async function listSuppliersForItem(itemId) {
  const { rows } = await query(
    `SELECT s.id, s.shop_id, s.name, s.contact_name, s.phone, s.email, s.notes,
            s.created_at, s.updated_at, iis.is_default
     FROM inventory_item_suppliers iis
     JOIN suppliers s ON s.id = iis.supplier_id AND s.deleted_at IS NULL
     WHERE iis.inventory_item_id = $1
     ORDER BY iis.is_default DESC, s.name`,
    [itemId]
  );
  return rows;
}

// --- Bulk operations shared across modules (7.6/7.7) ---

/**
 * Bulk fetch, scoped to the shop - serves two purposes: validating that
 * every referenced id actually belongs to this shop (compare the returned
 * row count to itemIds.length), and giving the CURRENT quantityOnHand for
 * each, needed before a stock-decreasing operation like wastage can check
 * "is there enough to waste this much" before writing anything.
 */
export async function findActiveItemsByIdsForShop(shopId, itemIds) {
  const { rows } = await query(
    `SELECT ${COLUMNS} FROM inventory_items
     WHERE id = ANY($1::uuid[]) AND shop_id = $2 AND deleted_at IS NULL`,
    [itemIds, shopId]
  );
  return rows;
}

// --- Ingredient <-> inventory item linking (7.9) ---

const INGREDIENT_LINK_COLUMNS = `id, shop_id, ingredient_id, inventory_item_id,
                                 conversion_factor, created_at, updated_at`;

/**
 * Throws Postgres unique-violation (23505) if this ingredient is already
 * linked to ANY inventory item in this shop - the (shop_id, ingredient_id)
 * unique constraint, not a per-pair one, since the deduction engine needs
 * exactly one answer per ingredient.
 *
 * Not built on attachRelationship/attachRelationshipWithQuantity: those
 * assume a two-FK-column join table, and this one is keyed on three
 * (shop + ingredient + item). Writing it out is clearer than widening a
 * shared helper for a single caller.
 */
export async function linkIngredientToInventoryItem(
  shopId,
  ingredientId,
  inventoryItemId,
  conversionFactor
) {
  const { rows } = await query(
    `INSERT INTO ingredient_inventory_links
       (shop_id, ingredient_id, inventory_item_id, conversion_factor)
     VALUES ($1, $2, $3, $4)
     RETURNING ${INGREDIENT_LINK_COLUMNS}`,
    [shopId, ingredientId, inventoryItemId, conversionFactor ?? 1]
  );
  return rows[0];
}

export async function updateIngredientLinkConversionFactor(
  shopId,
  ingredientId,
  inventoryItemId,
  conversionFactor
) {
  const { rows } = await query(
    `UPDATE ingredient_inventory_links
     SET conversion_factor = $4, updated_at = now()
     WHERE shop_id = $1 AND ingredient_id = $2 AND inventory_item_id = $3
     RETURNING ${INGREDIENT_LINK_COLUMNS}`,
    [shopId, ingredientId, inventoryItemId, conversionFactor]
  );
  return rows[0] ?? null;
}

export async function unlinkIngredientFromInventoryItem(shopId, ingredientId, inventoryItemId) {
  const { rows } = await query(
    `DELETE FROM ingredient_inventory_links
     WHERE shop_id = $1 AND ingredient_id = $2 AND inventory_item_id = $3
     RETURNING id`,
    [shopId, ingredientId, inventoryItemId]
  );
  return rows[0] ?? null;
}

/** Each row is the ingredient's own fields plus this link's conversion factor. */
export async function listIngredientLinksForItem(shopId, inventoryItemId) {
  const { rows } = await query(
    `SELECT i.id, i.company_id, i.name, i.unit, i.allergens,
            iil.conversion_factor, iil.created_at, iil.updated_at
     FROM ingredient_inventory_links iil
     JOIN ingredients i ON i.id = iil.ingredient_id AND i.deleted_at IS NULL
     WHERE iil.shop_id = $1 AND iil.inventory_item_id = $2
     ORDER BY i.name`,
    [shopId, inventoryItemId]
  );
  return rows;
}

/**
 * Bulk resolve ingredient -> (inventory item, conversion factor) for one
 * shop, the lookup the deduction engine (7.9) runs once per sale rather
 * than per ingredient. Joins inventory_items so an ingredient linked to a
 * since-soft-deleted stock item comes back as unlinked (no row) rather
 * than as a link pointing at a dead item - the engine then reports it as
 * skipped, which is the honest answer.
 */
export async function findIngredientLinksForShop(shopId, ingredientIds) {
  const { rows } = await query(
    `SELECT iil.ingredient_id, iil.inventory_item_id, iil.conversion_factor
     FROM ingredient_inventory_links iil
     JOIN inventory_items ii ON ii.id = iil.inventory_item_id AND ii.deleted_at IS NULL
     WHERE iil.shop_id = $1 AND iil.ingredient_id = ANY($2::uuid[])`,
    [shopId, ingredientIds]
  );
  return rows;
}

// --- Cross-shop overview (7.8) ---

/**
 * Every active item across every active shop in the company, joined for the
 * shop's name (needed to label rows in the overview response) and scoped by
 * shops.company_id rather than a single shop_id - the one place in this
 * module reads deliberately span shops, for the chain-owner "all locations"
 * view. Same lowStockOnly clause shape as listActiveItemsForShop (7.3).
 */
export async function listActiveItemsForCompany(companyId, { lowStockOnly } = {}) {
  const lowStockClause = lowStockOnly
    ? 'AND ii.low_stock_threshold IS NOT NULL AND ii.quantity_on_hand <= ii.low_stock_threshold'
    : '';
  const { rows } = await query(
    `SELECT ii.id, ii.shop_id, s.name AS shop_name, ii.name, ii.unit,
            ii.quantity_on_hand, ii.low_stock_threshold,
            ii.shelf_life_days, ii.shelf_life_opened_days, ii.sku, ii.created_at, ii.updated_at
     FROM inventory_items ii
     JOIN shops s ON s.id = ii.shop_id AND s.deleted_at IS NULL
     WHERE s.company_id = $1 AND ii.deleted_at IS NULL
       ${lowStockClause}
     ORDER BY s.name, ii.name`,
    [companyId]
  );
  return rows;
}

/**
 * Bulk stock adjustment via UPDATE...FROM unnest() - one atomic statement
 * for every affected item, regardless of how many are adjusted at once.
 * Relocated here from purchaseOrder.repository.js (7.7) - originally built
 * for receiving (7.6, always positive amounts), now shared with wastage
 * (always negative amounts) and 7.9/10.3's deduction engine - genuinely the
 * same mechanism either way, `quantity_on_hand + amount` handles all three
 * directions. Renamed from "increment" to "adjust" since that name would be
 * misleading once used for decrements too. Verified empirically (7.6) that
 * repeated calls against the same item correctly accumulate rather than
 * overwrite.
 *
 * `AND deleted_at IS NULL` + RETURNING id is the same-row-condition pattern
 * used everywhere else in this project to close a TOCTOU without a
 * transaction wrapper (10.3's inventory_deducted_at claim, the PO
 * deletion/receiving mutual exclusion) - a soft-delete racing in between an
 * earlier "is this item active" check and this call can never land stock on
 * the now-dead row, because the condition is checked as part of THIS same
 * UPDATE rather than a separate statement. Callers that need to know
 * whether every id was actually touched (e.g. createReceipt, which already
 * checked activeness earlier and wants to detect the rare case where a
 * delete won that race) compare the returned ids against what they expected;
 * callers that don't care (wastage, the deduction engine - both already
 * scope their own upstream reads to active items) can simply ignore the
 * return value, exactly as they do today.
 */
export async function adjustInventoryQuantities(inventoryItemIds, amounts) {
  const { rows } = await query(
    `UPDATE inventory_items
     SET quantity_on_hand = quantity_on_hand + delta.amount, updated_at = now()
     FROM (SELECT unnest($1::uuid[]) AS item_id, unnest($2::numeric[]) AS amount) AS delta
     WHERE inventory_items.id = delta.item_id AND inventory_items.deleted_at IS NULL
     RETURNING inventory_items.id`,
    [inventoryItemIds, amounts]
  );

  return rows.map((row) => row.id);
}