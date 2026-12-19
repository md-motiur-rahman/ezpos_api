import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import app from '../../src/app.js';
import { query } from '../../src/db/pool.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import { deductInventoryForSale } from '../../src/modules/inventory/saleDeduction.service.js';
import { enablePaymentMethod } from '../helpers/billing.js';

/**
 * Stock items are the recipe ingredients (stockIngredient.service.js): adding
 * stock is all it takes for a dish's recipe to use it, and a sale takes the
 * recipe amount off in the stock's own unit. Deductions are driven through
 * the engine directly, as inventoryDeduction.test.js does.
 */

function uniqueEmail(label) {
  return `${label}-${crypto.randomUUID()}@example.com`;
}

async function insertUser() {
  const passwordHash = await bcrypt.hash('irrelevant-password', 4); // low cost - tests only
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, full_name, email_verified_at)
     VALUES ($1, $2, 'Test Owner', now()) RETURNING id`,
    [uniqueEmail('stock-ingredient-owner'), passwordHash]
  );
  return rows[0].id;
}

function ownerHeaderFor(userId) {
  return `Bearer ${signAccessToken({ id: userId, email: 'irrelevant@example.com' })}`;
}

async function setupOwnerWithShop() {
  const userId = await insertUser();
  const header = ownerHeaderFor(userId);
  await request(app)
    .post('/api/companies')
    .set('Authorization', header)
    .send({
      name: `Stock Ingredient Ltd ${crypto.randomUUID()}`,
      addressLine1: '1 High Street',
      city: 'London',
      postcode: 'SW1A 1AA',
      country: 'UK',
      phone: '02012345678',
    });
  await request(app)
    .post('/api/companies/mine/business-type')
    .set('Authorization', header)
    .send({ businessType: 'chain' });
  await enablePaymentMethod(header);
  const shopRes = await request(app)
    .post('/api/shops')
    .set('Authorization', header)
    .send({
      name: 'Test Shop',
      addressLine1: '2 Market St',
      city: 'London',
      postcode: 'E1 1AA',
      country: 'UK',
      phone: '02011112222',
      vatRegistered: true,
    });
  return { userId, header, shopId: shopRes.body.id };
}

async function createCategory(header, name) {
  const res = await request(app)
    .post('/api/companies/mine/menu-categories')
    .set('Authorization', header)
    .send({ name });
  return res.body.id;
}

async function createMenuItem(header, categoryId, name) {
  const res = await request(app)
    .post('/api/companies/mine/menu-items')
    .set('Authorization', header)
    .send({ categoryId, name, price: 9.99 });
  return res.body.id;
}


async function createIngredient(header, name, unit) {
  const res = await request(app)
    .post('/api/companies/mine/ingredients')
    .set('Authorization', header)
    .send({ name, unit });
  return res.body.id;
}

async function addShop(header, name) {
  const res = await request(app)
    .post('/api/shops')
    .set('Authorization', header)
    .send({
      name,
      addressLine1: '3 Side St',
      city: 'London',
      postcode: 'E2 2BB',
      country: 'UK',
      phone: '02033334444',
      vatRegistered: true,
    });
  return res.body.id;
}

function createStock(header, shopId, body) {
  return request(app).post(`/api/shops/${shopId}/inventory-items`).set('Authorization', header).send(body);
}

async function stockQuantity(header, shopId, itemId) {
  const res = await request(app)
    .get(`/api/shops/${shopId}/inventory-items/${itemId}`)
    .set('Authorization', header);
  return res.body.quantityOnHand;
}

async function listIngredients(header) {
  const res = await request(app).get('/api/companies/mine/ingredients').set('Authorization', header);
  return res.body;
}

async function addToRecipe(header, itemId, ingredientId, quantity) {
  const res = await request(app)
    .post(`/api/companies/mine/menu-items/${itemId}/ingredients/${ingredientId}`)
    .set('Authorization', header)
    .send({ quantity });
  assert.equal(res.status, 201);
}

async function dish(header, name) {
  const categoryId = await createCategory(header, `Mains ${crypto.randomUUID()}`);
  return createMenuItem(header, categoryId, name);
}

test('adding stock makes it a recipe ingredient measured in its smallest unit', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const res = await createStock(header, shopId, { name: 'Chicken', unit: 'kg', quantityOnHand: 10 });

  assert.equal(res.status, 201);
  assert.ok(res.body.ingredientId);
  assert.deepEqual(res.body.allergens, []);

  const chicken = (await listIngredients(header)).find((i) => i.id === res.body.ingredientId);
  assert.equal(chicken.name, 'Chicken');
  assert.equal(chicken.unit, 'g');
  assert.deepEqual(chicken.stockShopIds, [shopId]);
});

test('selling a dish with 200 g of chicken takes 0.2 kg off 10 kg', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Chicken', unit: 'kg', quantityOnHand: 10 });
  const itemId = await dish(header, 'Chicken & Chips');
  await addToRecipe(header, itemId, stock.body.ingredientId, 200);

  await deductInventoryForSale(shopId, [{ menuItemId: itemId, quantity: 1 }]);

  assert.equal(await stockQuantity(header, shopId, stock.body.id), 9.8);
});

test('pieces deduct one for one: 5 drumsticks off 100', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Drumstick', unit: 'pcs', quantityOnHand: 100 });
  const itemId = await dish(header, 'Drumstick Box');
  await addToRecipe(header, itemId, stock.body.ingredientId, 5);

  await deductInventoryForSale(shopId, [{ menuItemId: itemId, quantity: 1 }]);

  assert.equal(await stockQuantity(header, shopId, stock.body.id), 95);
});

test('stock keeps 3 decimal places: 5 g of salt off 1 kg leaves 0.995 kg', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Salt', unit: 'kg', quantityOnHand: 1 });
  const itemId = await dish(header, 'Chips');
  await addToRecipe(header, itemId, stock.body.ingredientId, 5);

  await deductInventoryForSale(shopId, [{ menuItemId: itemId, quantity: 1 }]);

  assert.equal(await stockQuantity(header, shopId, stock.body.id), 0.995);
});

test('litres are used in ml', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Milk', unit: 'L', quantityOnHand: 2 });
  assert.equal(stock.body.unit, 'l');
  const itemId = await dish(header, 'Latte');
  await addToRecipe(header, itemId, stock.body.ingredientId, 250);

  await deductInventoryForSale(shopId, [{ menuItemId: itemId, quantity: 2 }]);

  assert.equal(await stockQuantity(header, shopId, stock.body.id), 1.5);
});

test('only kg, g, l, ml and pcs are accepted', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const res = await createStock(header, shopId, { name: 'Napkins', unit: 'box' });
  assert.equal(res.status, 400);
});

test('a second stock item with the same name in the same shop is refused, and nothing is half-created', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  await createStock(header, shopId, { name: 'Chicken', unit: 'kg' });

  const res = await createStock(header, shopId, { name: 'chicken', unit: 'g' });
  assert.equal(res.status, 409);

  const list = await request(app).get(`/api/shops/${shopId}/inventory-items`).set('Authorization', header);
  assert.equal(list.body.length, 1);
});

test('shops share the ingredient by name but each sale draws down its own shop', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const shopBId = await addShop(header, 'Second Shop');
  const a = await createStock(header, shopId, { name: 'Chicken', unit: 'kg', quantityOnHand: 10 });
  const b = await createStock(header, shopBId, { name: 'Chicken', unit: 'g', quantityOnHand: 5000 });

  assert.equal(a.body.ingredientId, b.body.ingredientId);
  const chicken = (await listIngredients(header)).find((i) => i.id === a.body.ingredientId);
  assert.deepEqual([...chicken.stockShopIds].sort(), [shopId, shopBId].sort());

  const itemId = await dish(header, 'Chicken & Chips');
  await addToRecipe(header, itemId, a.body.ingredientId, 200);
  await deductInventoryForSale(shopBId, [{ menuItemId: itemId, quantity: 1 }]);

  assert.equal(await stockQuantity(header, shopBId, b.body.id), 4800);
  assert.equal(await stockQuantity(header, shopId, a.body.id), 10);
});

test('renaming stock keeps its recipes deducting from it', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Chicken', unit: 'kg', quantityOnHand: 10 });
  const itemId = await dish(header, 'Chicken & Chips');
  await addToRecipe(header, itemId, stock.body.ingredientId, 200);

  const renamed = await request(app)
    .patch(`/api/shops/${shopId}/inventory-items/${stock.body.id}`)
    .set('Authorization', header)
    .send({ name: 'Chicken Breast' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.ingredientId, stock.body.ingredientId);

  await deductInventoryForSale(shopId, [{ menuItemId: itemId, quantity: 1 }]);
  assert.equal(await stockQuantity(header, shopId, stock.body.id), 9.8);
});

test('switching kg to g changes the conversion, not the recipe', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Chicken', unit: 'kg', quantityOnHand: 10 });
  const itemId = await dish(header, 'Chicken & Chips');
  await addToRecipe(header, itemId, stock.body.ingredientId, 200);

  await request(app)
    .patch(`/api/shops/${shopId}/inventory-items/${stock.body.id}`)
    .set('Authorization', header)
    .send({ unit: 'g', quantityOnHand: 10000 });

  await deductInventoryForSale(shopId, [{ menuItemId: itemId, quantity: 1 }]);
  assert.equal(await stockQuantity(header, shopId, stock.body.id), 9800);
});

test('a stock item used in recipes cannot change from weight to pieces', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Chicken', unit: 'kg', quantityOnHand: 10 });
  const itemId = await dish(header, 'Chicken & Chips');
  await addToRecipe(header, itemId, stock.body.ingredientId, 200);

  const res = await request(app)
    .patch(`/api/shops/${shopId}/inventory-items/${stock.body.id}`)
    .set('Authorization', header)
    .send({ unit: 'pcs' });
  assert.equal(res.status, 409);
  assert.equal((await request(app).get(`/api/shops/${shopId}/inventory-items/${stock.body.id}`).set('Authorization', header)).body.unit, 'kg');
});

test('allergens set on stock land on its ingredient', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const stock = await createStock(header, shopId, { name: 'Flour', unit: 'kg', allergens: ['gluten'] });
  assert.deepEqual(stock.body.allergens, ['gluten']);

  const updated = await request(app)
    .patch(`/api/shops/${shopId}/inventory-items/${stock.body.id}`)
    .set('Authorization', header)
    .send({ allergens: ['gluten', 'sesame'] });
  assert.deepEqual(updated.body.allergens, ['gluten', 'sesame']);
  const flour = (await listIngredients(header)).find((i) => i.id === stock.body.ingredientId);
  assert.deepEqual(flour.allergens, ['gluten', 'sesame']);
});

test('deleting unused stock removes its ingredient; stock still in a recipe leaves it with no shops', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  const unused = await createStock(header, shopId, { name: 'Paprika', unit: 'g' });
  const used = await createStock(header, shopId, { name: 'Chicken', unit: 'kg' });
  const itemId = await dish(header, 'Chicken & Chips');
  await addToRecipe(header, itemId, used.body.ingredientId, 200);

  for (const s of [unused, used]) {
    const res = await request(app)
      .delete(`/api/shops/${shopId}/inventory-items/${s.body.id}`)
      .set('Authorization', header);
    assert.equal(res.status, 200);
  }

  const ingredients = await listIngredients(header);
  assert.equal(ingredients.some((i) => i.id === unused.body.ingredientId), false);
  assert.deepEqual(ingredients.find((i) => i.id === used.body.ingredientId).stockShopIds, []);

  // and the name is free to use again
  const again = await createStock(header, shopId, { name: 'Chicken', unit: 'kg' });
  assert.equal(again.status, 201);
  assert.equal(again.body.ingredientId, used.body.ingredientId);
});

test('stock linked by hand before this keeps its conversion through a rename and an allergen edit', async () => {
  const { header, shopId } = await setupOwnerWithShop();
  // A sack counted in pieces, linked by hand to flour measured in g: 1 g = 0.00004 sacks.
  const sack = await createStock(header, shopId, { name: 'Flour Sack', unit: 'pcs', quantityOnHand: 10 });
  await query('DELETE FROM ingredient_inventory_links WHERE inventory_item_id = $1', [sack.body.id]);
  const flourId = await createIngredient(header, 'Flour', 'g');
  await request(app)
    .post(`/api/shops/${shopId}/inventory-items/${sack.body.id}/ingredient-links/${flourId}`)
    .set('Authorization', header)
    .send({ conversionFactor: 0.00004 });
  const itemId = await dish(header, 'Bread');
  await addToRecipe(header, itemId, flourId, 25000);

  for (const body of [{ allergens: ['gluten'] }, { name: 'Flour Sack 25kg' }]) {
    const res = await request(app)
      .patch(`/api/shops/${shopId}/inventory-items/${sack.body.id}`)
      .set('Authorization', header)
      .send(body);
    assert.equal(res.status, 200);
  }

  await deductInventoryForSale(shopId, [{ menuItemId: itemId, quantity: 1 }]);
  assert.equal(await stockQuantity(header, shopId, sack.body.id), 9);
});
