import { PrismaClient } from '@prisma/client';
import { uuidv7 } from 'uuidv7';
import argon2 from 'argon2';

const prisma = new PrismaClient();
const id = () => uuidv7();
const hash = (s: string) => argon2.hash(s, { type: argon2.argon2id });

// Seed reference from the mobile app (PRD).
const PRODUCTS: { name: string; category: string; price: number; color: string; badge: string }[] = [
  { name: 'Matcha Cihuy Signature', category: 'Signature', price: 32000, color: '#79CBAE', badge: 'MC' },
  { name: 'Strawberry Matcha', category: 'Matcha', price: 30000, color: '#FF9CC0', badge: 'SM' },
  { name: 'Matcha Latte', category: 'Matcha', price: 28000, color: '#A7D88C', badge: 'ML' },
  { name: 'Brown Sugar Boba', category: 'Boba', price: 25000, color: '#C99A6B', badge: 'BS' },
  { name: 'Taro Boba', category: 'Boba', price: 27000, color: '#B79AE0', badge: 'TB' },
  { name: 'Choco Boba', category: 'Boba', price: 26000, color: '#B0805F', badge: 'CB' },
  { name: 'Thai Tea', category: 'Tea', price: 22000, color: '#E8A05C', badge: 'TT' },
  { name: 'Lychee Tea', category: 'Tea', price: 24000, color: '#F58FA0', badge: 'LT' },
  { name: 'Creamy Matcha Float', category: 'Signature', price: 35000, color: '#8FD0B0', badge: 'MF' },
  { name: 'Peach Tea', category: 'Tea', price: 23000, color: '#F5B084', badge: 'PT' },
];

const CATEGORIES = ['Signature', 'Matcha', 'Boba', 'Tea'];

async function main() {
  console.log('Seeding CIAAAA POS…');

  const outletId = id();
  await prisma.outlet.create({
    data: {
      id: outletId,
      name: 'Ciaaaa Matcha Cihuy',
      address: 'Jl. Melati No.7, Bandung',
      timezone: 'Asia/Jakarta',
    },
  });

  await prisma.storeProfile.create({
    data: {
      outletId,
      displayName: 'Ciaaaa Matcha Cihuy',
      tagline: 'Matcha & Boba, cihuy!',
      address: 'Jl. Melati No.7, Bandung',
      qrisNmid: 'ID1024membr0083',
      receiptFooter: 'Terima kasih sudah ngopi di Ciaaaa!',
      currency: 'IDR',
    },
  });

  // Users
  await prisma.user.create({
    data: {
      id: id(),
      outletId,
      name: 'Administrator',
      email: 'admin@ciaaaa.test',
      role: 'admin',
      passwordHash: await hash('admin1234'),
    },
  });
  await prisma.user.create({
    data: {
      id: id(),
      outletId,
      name: 'Pering Ersiya',
      email: 'kasir@ciaaaa.test',
      role: 'kasir',
      passwordHash: await hash('kasir1234'),
    },
  });

  // Categories
  const categoryByName = new Map<string, string>();
  for (const [i, name] of CATEGORIES.entries()) {
    const catId = id();
    await prisma.category.create({ data: { id: catId, outletId, name, sortOrder: i } });
    categoryByName.set(name, catId);
  }

  // Payment methods
  await prisma.paymentMethod.createMany({
    data: [
      { id: id(), outletId, code: 'tunai', label: 'Tunai', sortOrder: 0 },
      { id: id(), outletId, code: 'qris', label: 'QRIS', sortOrder: 1, config: { nmid: 'ID1024membr0083' } },
    ],
  });

  // Modifier groups (apply to all drinks)
  const ukuranId = id();
  await prisma.modifierGroup.create({
    data: { id: ukuranId, outletId, name: 'Ukuran', selection: 'single', isRequired: true, sortOrder: 0 },
  });
  await prisma.modifier.createMany({
    data: [
      { id: id(), groupId: ukuranId, name: 'Reguler', priceDelta: 0, isDefault: true, sortOrder: 0 },
      { id: id(), groupId: ukuranId, name: 'Large', priceDelta: 5000, sortOrder: 1 },
    ],
  });

  const gulaId = id();
  await prisma.modifierGroup.create({
    data: { id: gulaId, outletId, name: 'Tingkat Gula', selection: 'single', isRequired: true, sortOrder: 1 },
  });
  await prisma.modifier.createMany({
    data: [
      { id: id(), groupId: gulaId, name: 'Normal', priceDelta: 0, isDefault: true, sortOrder: 0 },
      { id: id(), groupId: gulaId, name: 'Less Sugar', priceDelta: 0, sortOrder: 1 },
      { id: id(), groupId: gulaId, name: 'Extra Sweet', priceDelta: 0, sortOrder: 2 },
    ],
  });

  // Look up specific modifiers for recipe deltas
  const largeMod = await prisma.modifier.findFirstOrThrow({ where: { groupId: ukuranId, name: 'Large' } });
  const lessSugarMod = await prisma.modifier.findFirstOrThrow({ where: { groupId: gulaId, name: 'Less Sugar' } });

  // Units of measure (global)
  const uomMl = await prisma.uom.create({ data: { id: id(), code: 'ml', name: 'Milliliter' } });
  const uomG = await prisma.uom.create({ data: { id: id(), code: 'g', name: 'Gram' } });
  await prisma.uom.create({ data: { id: id(), code: 'pcs', name: 'Pieces' } });

  // Ingredients (raw materials) with cost per unit (integer rupiah per ml/g)
  const matcha = await prisma.ingredient.create({
    data: { id: id(), outletId, name: 'Matcha Powder', uomId: uomG.id, currentStock: 1000, reorderLevel: 200, costPerUnit: 300 },
  });
  const milk = await prisma.ingredient.create({
    data: { id: id(), outletId, name: 'Fresh Milk', uomId: uomMl.id, currentStock: 5000, reorderLevel: 1000, costPerUnit: 20 },
  });
  const sugar = await prisma.ingredient.create({
    data: { id: id(), outletId, name: 'Sugar', uomId: uomG.id, currentStock: 3000, reorderLevel: 500, costPerUnit: 15 },
  });

  // Products, each linked to both modifier groups
  const productIdByName = new Map<string, string>();
  for (const [i, p] of PRODUCTS.entries()) {
    const productId = id();
    productIdByName.set(p.name, productId);
    await prisma.product.create({
      data: {
        id: productId,
        outletId,
        categoryId: categoryByName.get(p.category) ?? null,
        name: p.name,
        basePrice: p.price,
        tileColor: p.color,
        badge: p.badge,
        sortOrder: i,
        modifierGroups: {
          create: [{ modifierGroupId: ukuranId }, { modifierGroupId: gulaId }],
        },
      },
    });
  }

  // Example base recipe (BOM) for Matcha Latte: 30g matcha + 150ml milk + 20g sugar
  const matchaLatteId = productIdByName.get('Matcha Latte')!;
  await prisma.productRecipe.createMany({
    data: [
      { id: id(), productId: matchaLatteId, ingredientId: matcha.id, qtyPerUnit: 30, uomId: uomG.id },
      { id: id(), productId: matchaLatteId, ingredientId: milk.id, qtyPerUnit: 150, uomId: uomMl.id },
      { id: id(), productId: matchaLatteId, ingredientId: sugar.id, qtyPerUnit: 20, uomId: uomG.id },
    ],
  });
  // Modifier recipe deltas: Large +100ml milk; Less Sugar −10g sugar
  await prisma.modifierRecipe.createMany({
    data: [
      { id: id(), modifierId: largeMod.id, ingredientId: milk.id, qtyDelta: 100, uomId: uomMl.id },
      { id: id(), modifierId: lessSugarMod.id, ingredientId: sugar.id, qtyDelta: -10, uomId: uomG.id },
    ],
  });

  console.log(`Done. Outlet ${outletId}`);
  console.log('Login: admin@ciaaaa.test / admin1234  |  kasir@ciaaaa.test / kasir1234');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
