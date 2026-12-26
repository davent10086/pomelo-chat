-- Only for databases without the historical system_integrity_v1 marker.
UPDATE friend f SET owner_id=fg.user_id FROM friend_group fg WHERE f.group_id=fg.id AND f.owner_id IS NULL;
CREATE TEMP TABLE repaired_seq ON COMMIT DROP AS
 SELECT id,room,room_seq AS old_seq,row_number() OVER(PARTITION BY room ORDER BY id) AS new_seq FROM message;
CREATE INDEX ON repaired_seq(room,old_seq);
UPDATE conversation_read cr SET last_read_seq=(
 SELECT coalesce(max(s.new_seq),0) FROM repaired_seq s WHERE s.room=c.room AND s.old_seq<=cr.last_read_seq
) FROM conversation c WHERE c.id=cr.conversation_id;
UPDATE message m SET room_seq=s.new_seq FROM repaired_seq s WHERE m.id=s.id;
UPDATE conversation c SET last_seq=r.total,last_message_id=r.latest
FROM (SELECT c.id,count(m.id) total,max(m.id) latest FROM conversation c LEFT JOIN message m ON m.room=c.room GROUP BY c.id) r
WHERE c.id=r.id;
INSERT INTO message_attachment(message_id,file_id)
 SELECT m.id,f.id FROM message m JOIN file_metadata f ON f.owner_id=m.sender_id AND f.storage_path=m.content
 WHERE m.media_type<>'text' AND m.media_type=f.media_type AND f.status='ready' ON CONFLICT DO NOTHING;
INSERT INTO schema_migrations(id) VALUES ('system_integrity_v1');
