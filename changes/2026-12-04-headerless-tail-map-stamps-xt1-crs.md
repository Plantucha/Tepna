---
bump: patch
type: fixed
brief: none
---

# A headerless ACC file with a leading column is refused, not read at the wrong stamps

`xyzColsByTail` pins the three axes from the row tail, which a leading column cannot move. It then named the
two stamp columns `phone: 0` and `ns: 1` for every layout. A leading index column gave `relNs` NaN and `tMs`
null on every row. A leading host-epoch column gave a `tMs` 4 h before the row's own stamp. Both nodes
returned the same numbers, and no count recorded the loss.

The map now checks that field 1 is an unsigned integer, which is how the consumer reads the device counter.
When it is not, the map returns null and the parser counts every row in `_unmappedDropped`. The canonical
5-column and 6-column layouts parse as before. PpgDex and MotionDex both change.
