import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ApiExtraModels, ApiProperty, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  ApiCursorPaginatedResponse,
  type CursorPaginated,
  paginate,
  Paginate,
  type PaginateQuery,
  PaginateService,
  PaginationModule,
} from '@nestarc/pagination';
import { createPaginateQuery } from '@nestarc/pagination/testing';
import { PrismaClient, type Item } from './generated/client.js';

const schema = `pagination_${randomUUID().replaceAll('-', '')}`;
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }, { schema }),
});
let counts = 0;
const extended = prisma.$extends({
  query: {
    item: {
      count({ args, query }) {
        counts++;
        return query(args);
      },
    },
  },
});

class ItemDto {
  @ApiProperty() id!: number;
  @ApiProperty() category!: string;
}

@ApiExtraModels(ItemDto)
@Controller('items')
class ItemsController {
  constructor(private readonly pages: PaginateService) {}

  @Get()
  @ApiCursorPaginatedResponse(ItemDto, { filterableColumns: { category: ['$eq'] } })
  list(@Paginate() query: PaginateQuery) {
    return this.pages.paginate<Item>(query, extended.item, {
      paginationType: 'cursor',
      cursorStrategy: 'keyset',
      cursorColumns: ['id'],
      sortableColumns: ['id'],
      defaultSortBy: [['id', 'ASC']],
      filterableColumns: { category: ['$eq'] },
    });
  }
}

@Module({
  imports: [PaginationModule.forRoot({ maxLimit: 2, withTotalCount: true })],
  controllers: [ItemsController],
})
class AppModule {}

const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
let created = false;
try {
  await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  created = true;
  await prisma.$executeRawUnsafe(
    `CREATE TABLE "${schema}"."Item" (id INT PRIMARY KEY, category TEXT NOT NULL)`,
  );
  await prisma.item.createMany({
    data: ['a', 'b', 'a', 'b', 'a'].map((category, id) => ({ id, category })),
  });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const docs = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  const operation = docs.paths['/items']?.get;
  assert.ok(operation);
  assert.ok(operation.parameters?.some(p => 'name' in p && p.name === 'after'));
  assert.match(JSON.stringify(operation.responses[200]), /#\/components\/schemas\/ItemDto/);
  assert.ok(docs.components?.schemas?.ItemDto);

  async function read(path: string | null): Promise<CursorPaginated<Item>> {
    assert.ok(path);
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    return response.json() as Promise<CursorPaginated<Item>>;
  }

  const { path } = createPaginateQuery({ path: '/items' });
  const first = await read(path + '?limit=20&filter.category=$eq:a');
  assert.deepEqual(first.data.map(item => item.id), [0, 2]);
  assert.equal(first.meta.totalItems, 3);
  assert.equal(counts, 1);
  const last = await read(first.links.next);
  assert.deepEqual(last.data.map(item => item.id), [4]);
  assert.equal(last.links.next, null);
  assert.deepEqual((await read(last.links.previous)).data, first.data);
  assert.equal((await fetch(base + path + '?filter.id=$eq:1')).status, 400);
  const offset = await paginate<Item>({ path }, extended.item, {
    sortableColumns: ['id'],
    where: { category: 'b' },
    countStrategy: 'custom',
    countQuery: ({ where, delegate }) => delegate.count({ where }),
  });
  assert.equal(offset.meta.totalItems, 2);
  console.log('PASS Nest 12 HTTP, Swagger, Prisma filters, limits and cursor round trip');
} finally {
  try {
    if (created) await prisma.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
  } finally {
    await Promise.all([app.close(), prisma.$disconnect()]);
  }
}
