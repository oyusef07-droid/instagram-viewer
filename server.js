const express = require("express");
const axios = require("axios");
const cors = require("cors");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ── Helper: extract shortcode from any Instagram URL ──────────────────────────
function extractShortcode(url) {
  const match = url.match(
    /instagram\.com\/(?:p|reel|tv|reels)\/([A-Za-z0-9_-]+)/
  );
  return match ? match[1] : null;
}

// ── Route: fetch Instagram post info ─────────────────────────────────────────
app.get("/api/fetch", async (req, res) => {
  const { url } = req.query;

  if (!url) {
    return res.status(400).json({ error: "مفيش URL جه" });
  }

  const shortcode = extractShortcode(url);
  if (!shortcode) {
    return res.status(400).json({ error: "رابط Instagram مش صح" });
  }

  try {
    // Instagram's internal JSON endpoint — works without login for public posts
    const igUrl = `https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`;

    const response = await axios.get(igUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: "https://www.instagram.com/",
        "X-IG-App-ID": "936619743392459",
        "X-ASBD-ID": "198387",
        "X-IG-WWW-Claim": "0",
        Origin: "https://www.instagram.com",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
      },
      timeout: 15000,
    });

    const data = response.data;
    const item = data?.items?.[0];

    if (!item) {
      // fallback to oEmbed for display info only
      return fetchOembed(shortcode, res);
    }

    const isVideo = item.media_type === 2;
    const isCarousel = item.media_type === 8;

    // Collect media URLs
    const mediaList = [];

    if (isCarousel && item.carousel_media) {
      item.carousel_media.forEach((m, i) => {
        if (m.media_type === 2 && m.video_versions?.length) {
          mediaList.push({
            index: i + 1,
            type: "video",
            url: m.video_versions[0].url,
            thumb: m.image_versions2?.candidates?.[0]?.url || null,
          });
        } else if (m.image_versions2?.candidates?.length) {
          mediaList.push({
            index: i + 1,
            type: "image",
            url: m.image_versions2.candidates[0].url,
            thumb: m.image_versions2.candidates[0].url,
          });
        }
      });
    } else if (isVideo && item.video_versions?.length) {
      mediaList.push({
        index: 1,
        type: "video",
        url: item.video_versions[0].url,
        thumb: item.image_versions2?.candidates?.[0]?.url || null,
      });
    } else if (item.image_versions2?.candidates?.length) {
      mediaList.push({
        index: 1,
        type: "image",
        url: item.image_versions2.candidates[0].url,
        thumb: item.image_versions2.candidates[0].url,
      });
    }

    const result = {
      shortcode,
      username: item.user?.username || "unknown",
      fullName: item.user?.full_name || "",
      caption: item.caption?.text || "",
      likeCount: item.like_count || 0,
      commentCount: item.comment_count || 0,
      takenAt: item.taken_at
        ? new Date(item.taken_at * 1000).toLocaleDateString("ar-EG")
        : "",
      isVideo,
      isCarousel,
      mediaList,
      postUrl: `https://www.instagram.com/p/${shortcode}/`,
    };

    return res.json({ success: true, data: result });
  } catch (err) {
    // If Instagram blocked us, fallback to oEmbed (shows embed only)
    console.error("Main fetch failed:", err.message);
    return fetchOembed(shortcode, res);
  }
});

// ── oEmbed fallback ───────────────────────────────────────────────────────────
async function fetchOembed(shortcode, res) {
  try {
    const oembedUrl = `https://www.instagram.com/api/v1/oembed/?url=https://www.instagram.com/p/${shortcode}/&omitscript=false`;
    const r = await axios.get(oembedUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; InstagramViewer/1.0)",
      },
      timeout: 10000,
    });
    const d = r.data;
    return res.json({
      success: true,
      fallback: true,
      data: {
        shortcode,
        username: d.author_name || "",
        fullName: "",
        caption: d.title || "",
        likeCount: 0,
        commentCount: 0,
        takenAt: "",
        isVideo: false,
        isCarousel: false,
        mediaList: d.thumbnail_url
          ? [{ index: 1, type: "image", url: d.thumbnail_url, thumb: d.thumbnail_url }]
          : [],
        embedHtml: d.html || null,
        postUrl: `https://www.instagram.com/p/${shortcode}/`,
      },
    });
  } catch (fallbackErr) {
    return res.status(500).json({
      error:
        "تعذّر جلب المحتوى. الحساب ممكن يكون خاص، أو Instagram قفل الطلب مؤقتاً. جرب تاني.",
    });
  }
}

// ── Route: proxy-download a media URL ────────────────────────────────────────
app.get("/api/download", async (req, res) => {
  const { url, filename } = req.query;

  if (!url) {
    return res.status(400).json({ error: "مفيش URL" });
  }

  // Security: only allow Instagram CDN domains
  const allowed = [
    "scontent",
    "cdninstagram",
    "fbcdn.net",
    "instagram.com",
  ];
  const isAllowed = allowed.some((d) => url.includes(d));
  if (!isAllowed) {
    return res.status(403).json({ error: "URL مش مسموح بيه" });
  }

  try {
    const response = await axios.get(url, {
      responseType: "stream",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Referer: "https://www.instagram.com/",
      },
      timeout: 30000,
    });

    const contentType =
      response.headers["content-type"] || "application/octet-stream";
    const ext = contentType.includes("video") ? "mp4" : "jpg";
    const name = filename || `instagram_media_${Date.now()}.${ext}`;

    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader(
      "Content-Length",
      response.headers["content-length"] || ""
    );

    response.data.pipe(res);
  } catch (err) {
    console.error("Download error:", err.message);
    res.status(500).json({ error: "فشل التحميل" });
  }
});

// ── Catch-all → index.html ────────────────────────────────────────────────────
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`✅ Server running on port ${PORT}`);
});
