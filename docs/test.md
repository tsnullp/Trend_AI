# 1) 자동완성/칩

node jobs/fetch_autocomplete.js

# 2) 제목/설명/해시태그 (API 키 세팅된 경우)

node jobs/fetch_video_meta.js

# 3) 댓글

node jobs/fetch_comments.js

# 4) 병합/분류

node jobs/merge_events.js

# 5) 리포트

node jobs/report_daily.js

// 제작 후보
db.keywords.find({ seniorScore: { $gte: 0.5 }, sourceCount: { $gte: 3 } })
.sort({ sourceCount: -1 }).limit(20)

// 도메인 분포
db.keywords.aggregate([
{ $unwind: { path: "$domainTags", preserveNullAndEmptyArrays: true } },
{ $group: { _id: "$domainTags", c: { $sum: 1 } } }, { $sort: { c: -1 } }
])

// 최근 승격 시드
db.seeds.find().sort({ firstSeen: -1 }).limit(10)
