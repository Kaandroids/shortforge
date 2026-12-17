import { Table } from '@mantine/core';
import type { ReactNode } from 'react';

export interface FigureColumn {
  /** The column heading. */
  label: ReactNode;
  /** A number column is right-aligned. */
  numeric?: boolean;
  /** The heading is for assistive technology only (a column of decorative flags). */
  hidden?: boolean;
}

export interface FigureRow {
  key: string;
  cells: ReactNode[];
  /** The row is set in bold. */
  strong?: boolean;
}

/** The numbers of a chart as a table: the text alternative every chart has. */
export function FigureTable({
  id,
  caption,
  columns,
  rows,
}: {
  id?: string;
  caption: string;
  columns: FigureColumn[];
  rows: FigureRow[];
}) {
  return (
    <Table id={id} fz="sm" withRowBorders>
      <Table.Caption style={{ captionSide: 'top', textAlign: 'left' }}>{caption}</Table.Caption>
      <Table.Thead>
        <Table.Tr>
          {columns.map((column, index) => (
            <Table.Th
              key={index}
              scope="col"
              style={column.numeric ? { textAlign: 'right' } : undefined}
            >
              {column.hidden ? (
                <span
                  style={{
                    position: 'absolute',
                    width: 1,
                    height: 1,
                    overflow: 'hidden',
                    clip: 'rect(0 0 0 0)',
                  }}
                >
                  {column.label}
                </span>
              ) : (
                column.label
              )}
            </Table.Th>
          ))}
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((row) => (
          <Table.Tr key={row.key} fw={row.strong ? 700 : undefined}>
            {row.cells.map((cell, index) => (
              <Table.Td
                key={index}
                style={
                  columns[index]?.numeric
                    ? { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
                    : undefined
                }
              >
                {cell}
              </Table.Td>
            ))}
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
