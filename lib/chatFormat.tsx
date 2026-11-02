import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Fonts } from '@/constants/fonts'
import { useTheme } from '@/lib/theme'

type Block =
  | { type: 'p'; lines: string[] }
  | { type: 'title'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; header: string[]; rows: string[][] }

function splitRow(line: string) {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null
  let body = trimmed
  if (body.startsWith('|')) body = body.slice(1)
  if (body.endsWith('|')) body = body.slice(0, -1)
  const cells = body.split('|').map((cell) => cell.trim())
  return cells.length >= 2 ? cells : null
}

function isSeparator(line: string) {
  const cells = splitRow(line)
  return !!cells && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

function isTableStart(lines: string[], index: number) {
  return index + 1 < lines.length && splitRow(lines[index]) !== null && isSeparator(lines[index + 1])
}

function pad(cells: string[], width: number) {
  const next = cells.slice(0, width)
  while (next.length < width) next.push('')
  return next
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) {
      index += 1
      continue
    }
    if (isTableStart(lines, index)) {
      const header = splitRow(lines[index]) ?? []
      index += 2
      const rows: string[][] = []
      while (index < lines.length && lines[index].trim() && !isSeparator(lines[index])) {
        const cells = splitRow(lines[index])
        if (!cells) break
        rows.push(pad(cells, header.length))
        index += 1
      }
      blocks.push({ type: 'table', header, rows })
      continue
    }
    if (/^#{1,3}\s+/.test(line)) {
      blocks.push({ type: 'title', text: line.replace(/^#{1,3}\s+/, '') })
      index += 1
      continue
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^[-*]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^[-*]\s+/, ''))
        index += 1
      }
      blocks.push({ type: 'ul', items })
      continue
    }
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\d+\.\s+/, ''))
        index += 1
      }
      blocks.push({ type: 'ol', items })
      continue
    }
    const paragraph: string[] = []
    while (
      index < lines.length &&
      lines[index].trim() &&
      !isTableStart(lines, index) &&
      !/^#{1,3}\s+/.test(lines[index]) &&
      !/^[-*]\s+/.test(lines[index]) &&
      !/^\d+\.\s+/.test(lines[index])
    ) {
      paragraph.push(lines[index].trim())
      index += 1
    }
    blocks.push({ type: 'p', lines: paragraph })
  }
  return blocks
}

function InlineText({ text, color, bold }: { text: string; color: string; bold?: boolean }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`)/g).filter(Boolean)
  return (
    <Text style={{ color, fontFamily: bold ? Fonts.semibold : Fonts.regular, fontSize: 15, lineHeight: 22 }}>
      {parts.map((part, index) => {
        if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
          return (
            <Text key={index} style={{ fontFamily: Fonts.semibold }}>
              {part.slice(2, -2)}
            </Text>
          )
        }
        if (part.startsWith('`') && part.endsWith('`')) {
          return (
            <Text key={index} style={{ fontFamily: Fonts.medium, fontSize: 13 }}>
              {part.slice(1, -1)}
            </Text>
          )
        }
        return <Text key={index}>{part}</Text>
      })}
    </Text>
  )
}

export function AssistantMarkdown({ content }: { content: string }) {
  const { colors } = useTheme()
  const blocks = parseBlocks(content)
  return (
    <View style={styles.wrap}>
      {blocks.map((block, index) => {
        if (block.type === 'title') {
          return (
            <View key={index} style={styles.block}>
              <InlineText text={block.text} color={colors.text} bold />
            </View>
          )
        }
        if (block.type === 'p') {
          return (
            <View key={index} style={styles.block}>
              {block.lines.map((line, lineIndex) => (
                <InlineText key={lineIndex} text={line} color={colors.text} />
              ))}
            </View>
          )
        }
        if (block.type === 'ul' || block.type === 'ol') {
          return (
            <View key={index} style={styles.block}>
              {block.items.map((item, itemIndex) => (
                <View key={itemIndex} style={styles.listRow}>
                  <Text style={{ color: colors.text, fontFamily: Fonts.regular, width: 18 }}>
                    {block.type === 'ol' ? `${itemIndex + 1}.` : '•'}
                  </Text>
                  <View style={{ flex: 1 }}>
                    <InlineText text={item} color={colors.text} />
                  </View>
                </View>
              ))}
            </View>
          )
        }
        return (
          <View key={index} style={[styles.table, { borderColor: colors.border }]}>
            <View style={[styles.tableRow, { borderBottomColor: colors.border }]}>
              {block.header.map((cell, cellIndex) => (
                <Text
                  key={cellIndex}
                  style={[
                    styles.cell,
                    styles.head,
                    { color: colors.text, fontFamily: Fonts.semibold, textAlign: cellIndex === 0 ? 'left' : 'right' },
                  ]}
                >
                  {cell.replace(/\*\*/g, '')}
                </Text>
              ))}
            </View>
            {block.rows.map((row, rowIndex) => (
              <View key={rowIndex} style={[styles.tableRow, { borderBottomColor: colors.border }]}>
                {row.map((cell, cellIndex) => (
                  <Text
                    key={cellIndex}
                    style={[
                      styles.cell,
                      { color: colors.text, fontFamily: Fonts.regular, textAlign: cellIndex === 0 ? 'left' : 'right' },
                    ]}
                  >
                    {cell.replace(/\*\*/g, '')}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  block: { gap: 2 },
  listRow: { flexDirection: 'row', gap: 4, marginBottom: 2 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, overflow: 'hidden' },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { flex: 1, paddingHorizontal: 8, paddingVertical: 6, fontSize: 12 },
  head: {},
})
