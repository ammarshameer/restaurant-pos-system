import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import {
  isB2Configured,
  isBase64ImageDataUrl,
  uploadDataUrlToB2,
} from '../src/services/storage.service';

const prisma = new PrismaClient();

async function main() {
  if (!isB2Configured()) {
    console.error(
      '❌ Backblaze B2 is not configured. Set B2_ENDPOINT, B2_REGION, B2_BUCKET, B2_KEY_ID, and B2_APPLICATION_KEY in apps/backend/.env.'
    );
    process.exit(1);
  }

  let migrated = 0;
  let skipped = 0;
  let failed = 0;

  // 1. Restaurant logos
  const restaurants = await prisma.restaurant.findMany({
    where: { logoUrl: { startsWith: 'data:image/' } },
    select: { id: true, name: true, logoUrl: true },
  });
  for (const r of restaurants) {
    if (!isBase64ImageDataUrl(r.logoUrl)) {
      skipped++;
      continue;
    }
    try {
      const url = await uploadDataUrlToB2(r.logoUrl!, r.id, 'branding');
      await prisma.restaurant.update({ where: { id: r.id }, data: { logoUrl: url } });
      migrated++;
      console.log(`✓ Restaurant "${r.name}" logo -> ${url}`);
    } catch (err: any) {
      failed++;
      console.error(`✗ Restaurant "${r.name}" (${r.id}): ${err?.message || err}`);
    }
  }

  // 2. Employee / Owner logos
  const employees = await prisma.employee.findMany({
    where: { logoUrl: { startsWith: 'data:image/' } },
    select: { id: true, restaurantId: true, firstName: true, logoUrl: true },
  });
  for (const e of employees) {
    if (!isBase64ImageDataUrl(e.logoUrl)) {
      skipped++;
      continue;
    }
    try {
      const url = await uploadDataUrlToB2(e.logoUrl!, e.restaurantId, 'employees');
      await prisma.employee.update({ where: { id: e.id }, data: { logoUrl: url } });
      migrated++;
      console.log(`✓ Employee "${e.firstName}" logo -> ${url}`);
    } catch (err: any) {
      failed++;
      console.error(`✗ Employee "${e.firstName}" (${e.id}): ${err?.message || err}`);
    }
  }

  // 3. MenuItem images
  const menuItems = await prisma.menuItem.findMany({
    where: { imageUrl: { startsWith: 'data:image/' } },
    select: { id: true, restaurantId: true, name: true, imageUrl: true },
  });
  for (const m of menuItems) {
    if (!isBase64ImageDataUrl(m.imageUrl)) {
      skipped++;
      continue;
    }
    try {
      const url = await uploadDataUrlToB2(m.imageUrl!, m.restaurantId, 'menu');
      await prisma.menuItem.update({ where: { id: m.id }, data: { imageUrl: url } });
      migrated++;
      console.log(`✓ MenuItem "${m.name}" -> ${url}`);
    } catch (err: any) {
      failed++;
      console.error(`✗ MenuItem "${m.name}" (${m.id}): ${err?.message || err}`);
    }
  }

  // 4. Deal images
  const deals = await prisma.deal.findMany({
    where: { imageUrl: { startsWith: 'data:image/' } },
    select: { id: true, restaurantId: true, name: true, imageUrl: true },
  });
  for (const d of deals) {
    if (!isBase64ImageDataUrl(d.imageUrl)) {
      skipped++;
      continue;
    }
    try {
      const url = await uploadDataUrlToB2(d.imageUrl!, d.restaurantId, 'deals');
      await prisma.deal.update({ where: { id: d.id }, data: { imageUrl: url } });
      migrated++;
      console.log(`✓ Deal "${d.name}" -> ${url}`);
    } catch (err: any) {
      failed++;
      console.error(`✗ Deal "${d.name}" (${d.id}): ${err?.message || err}`);
    }
  }

  console.log(`\nMigration complete: ${migrated} migrated, ${skipped} skipped, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

