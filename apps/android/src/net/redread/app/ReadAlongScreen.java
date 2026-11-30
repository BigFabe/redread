package net.redread.app;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.text.*;
import android.text.style.*;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.util.ArrayList;

/**
 * Shows the listening version while an episode plays: the sentence being
 * spoken is highlighted and kept in view. Scrolling by hand pauses following
 * until "Back to current sentence"; tapping a sentence seeks there. Timing
 * comes from the server (GET /api/articles/{id}/read-along?version=...).
 */
final class ReadAlongScreen {
    static final String[] SIZES = {"small", "medium", "large", "xlarge"};
    private static final int[] SIZE_SP = {16, 18, 20, 23};
    private static final int HIGHLIGHT = 0x33d74752, PAST = 0xff9a9ba8;

    private final MainActivity ui;
    private final String articleId, audioId, title;
    private final Dialog dialog;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ScrollView scroll;
    private final TextView body, meta, note, resume, elapsed, total, chapter, sync;
    private final ImageButton toggle, follow, smaller, larger, chapterPrevious, chapterNext;
    private final Button speed;
    private final SeekBar seek;
    private final LinearLayout chapters;
    private boolean seeking;
    private PlaybackService seekPlayer;
    private int seekGeneration;
    private final ArrayList<int[]> sentences = new ArrayList<>(); // {startMs, textStart, textEnd}
    private final BackgroundColorSpan highlight = new BackgroundColorSpan(HIGHLIGHT);
    private final ForegroundColorSpan past = new ForegroundColorSpan(PAST);
    private int active = -1;
    private boolean following = true, first = true;
    private float downX, downY, touchX, touchY;
    private final Runnable tick = new Runnable() { public void run() { update(); handler.postDelayed(this, 120); } };

    ReadAlongScreen(MainActivity ui, String articleId, String audioId, String title) {
        this.ui = ui; this.articleId = articleId; this.audioId = audioId; this.title = title;
        dialog = new Dialog(ui, android.R.style.Theme_Material_Light_NoActionBar);
        FrameLayout frame = new FrameLayout(ui); frame.setBackgroundColor(MainActivity.BG);
        LinearLayout root = ui.column(); frame.addView(root, new FrameLayout.LayoutParams(-1, -1));
        frame.setOnApplyWindowInsetsListener((view, insets) -> { view.setPadding(0, insets.getSystemWindowInsetTop(), 0, insets.getSystemWindowInsetBottom()); return insets.consumeSystemWindowInsets(); });

        LinearLayout toolbar = ui.row(); toolbar.setPadding(ui.dp(4), 0, ui.dp(8), 0);
        toolbar.addView(ui.icon("down", "Close player", dialog::dismiss));
        TextView heading = ui.text("Now playing", 15, MainActivity.INK); ui.bold(heading); heading.setSingleLine(true);
        toolbar.addView(heading, new LinearLayout.LayoutParams(0, -2, 1));
        smaller = ui.icon("smaller", "Smaller text", () -> resize(-1)); larger = ui.icon("larger", "Larger text", () -> resize(1));
        follow = ui.icon("locate", "Follow along automatically", () -> { if (following) setFollowing(false); else backToCurrent(); });
        toolbar.addView(smaller); toolbar.addView(larger); toolbar.addView(follow);
        root.addView(toolbar, new LinearLayout.LayoutParams(-1, ui.dp(56)));
        root.addView(divider());

        scroll = new ScrollView(ui); scroll.setClipToPadding(false);
        LinearLayout content = ui.column(); content.setPadding(ui.dp(24), ui.dp(20), ui.dp(24), 0);
        meta = ui.text("", 12, MainActivity.MUTED); meta.setAllCaps(true); meta.setLetterSpacing(.06f); content.addView(meta);
        TextView name = ui.text(title, 26, MainActivity.INK); ui.bold(name); name.setLineSpacing(0, 1.1f); content.addView(name);
        note = ui.text("Preparing read-along text…", 14, MainActivity.MUTED); note.setPadding(0, ui.dp(18), 0, 0); content.addView(note);
        body = new TextView(ui); body.setTypeface(ui.bodyFont); body.setTextColor(MainActivity.INK); body.setLineSpacing(0, 1.45f);
        body.setPadding(0, ui.dp(22), 0, ui.getResources().getDisplayMetrics().heightPixels * 2 / 5);
        content.addView(body, new LinearLayout.LayoutParams(-1, -2));
        // The "back to current sentence" pill floats just above the player controls.
        FrameLayout reading = new FrameLayout(ui);
        scroll.addView(content); reading.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
        root.addView(reading, new LinearLayout.LayoutParams(-1, 0, 1));
        resume = ui.text("Back to current sentence", 14, Color.WHITE); resume.setTypeface(ui.headingFont); resume.setGravity(Gravity.CENTER);
        GradientDrawable pill = new GradientDrawable(); pill.setColor(MainActivity.INK); pill.setCornerRadius(ui.dp(24)); resume.setBackground(pill);
        resume.setPadding(ui.dp(20), ui.dp(10), ui.dp(20), ui.dp(10)); resume.setElevation(ui.dp(6)); resume.setVisibility(View.GONE);
        resume.setOnClickListener(v -> backToCurrent());
        FrameLayout.LayoutParams resumeLayout = new FrameLayout.LayoutParams(-2, ui.dp(44), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        resumeLayout.bottomMargin = ui.dp(16); reading.addView(resume, resumeLayout);

        // The full player: position, chapters, transport, speed and sync, below the text.
        LinearLayout player = ui.column(); player.setBackgroundColor(Color.WHITE); player.setPadding(ui.dp(12), ui.dp(6), ui.dp(12), ui.dp(4));
        player.setElevation(ui.dp(8));
        seek = new SeekBar(ui); seek.setContentDescription("Playback position");
        seek.setProgressTintList(android.content.res.ColorStateList.valueOf(MainActivity.RED)); seek.setThumbTintList(android.content.res.ColorStateList.valueOf(MainActivity.RED));
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            public void onProgressChanged(SeekBar bar, int value, boolean user) { if (user) elapsed.setText(MainActivity.clock(value)); }
            public void onStartTrackingTouch(SeekBar bar) { seeking = true; seekPlayer = player(); seekGeneration = seekPlayer == null ? -1 : seekPlayer.identityGeneration(); }
            public void onStopTrackingTouch(SeekBar bar) {
                PlaybackService p = player();
                // Never seek an episode that replaced the one being dragged.
                if (p != null && p == seekPlayer && p.identityGeneration() == seekGeneration) { p.seek(bar.getProgress()); setFollowing(true); }
                seeking = false; seekPlayer = null;
            }
        });
        player.addView(seek, new LinearLayout.LayoutParams(-1, ui.dp(32)));
        LinearLayout times = ui.row(); times.setPadding(ui.dp(16), 0, ui.dp(16), 0);
        elapsed = ui.text("0:00", 12, MainActivity.MUTED); elapsed.setFontFeatureSettings("tnum"); times.addView(elapsed, new LinearLayout.LayoutParams(0, -2, 1));
        total = ui.text("", 12, MainActivity.MUTED); total.setFontFeatureSettings("tnum"); total.setGravity(Gravity.END); times.addView(total, new LinearLayout.LayoutParams(0, -2, 1));
        player.addView(times);

        chapters = ui.row(); chapters.setVisibility(View.GONE);
        chapterPrevious = ui.icon("previous", "Previous chapter", () -> { PlaybackService p = player(); if (p != null) { p.skipChapter(false); setFollowing(true); } });
        chapterNext = ui.icon("next", "Next chapter", () -> { PlaybackService p = player(); if (p != null) { p.skipChapter(true); setFollowing(true); } });
        chapter = ui.text("", 13, MainActivity.INK); chapter.setGravity(Gravity.CENTER); chapter.setMaxLines(2); chapter.setEllipsize(TextUtils.TruncateAt.END);
        chapter.setMinHeight(ui.dp(44)); chapter.setOnClickListener(v -> { if (player() != null) ui.showChapters(); });
        chapters.addView(chapterPrevious); chapters.addView(chapter, new LinearLayout.LayoutParams(0, -2, 1)); chapters.addView(chapterNext);
        player.addView(chapters, new LinearLayout.LayoutParams(-1, -2));

        LinearLayout controls = ui.row(); controls.setGravity(Gravity.CENTER);
        speed = ui.button("1×", () -> { if (player() != null) ui.showPlaybackSpeed(); }); speed.setSingleLine(true);
        controls.addView(speed, new LinearLayout.LayoutParams(0, ui.dp(48), 1));
        controls.addView(ui.icon("back", "Back 15 seconds", () -> { PlaybackService p = player(); if (p != null) { p.seek(p.position() - 15000); setFollowing(true); } }), new LinearLayout.LayoutParams(0, ui.dp(48), 1));
        toggle = ui.icon("play", "Play", ui::togglePlayback);
        GradientDrawable circle = new GradientDrawable(); circle.setShape(GradientDrawable.OVAL); circle.setColor(MainActivity.RED); toggle.setBackground(circle);
        toggle.setPadding(ui.dp(16), ui.dp(16), ui.dp(16), ui.dp(16));
        LinearLayout.LayoutParams toggleLayout = new LinearLayout.LayoutParams(ui.dp(60), ui.dp(60)); toggleLayout.setMargins(ui.dp(8), 0, ui.dp(8), 0);
        controls.addView(toggle, toggleLayout);
        controls.addView(ui.icon("forward", "Forward 30 seconds", () -> { PlaybackService p = player(); if (p != null) { p.seek(p.position() + 30000); setFollowing(true); } }), new LinearLayout.LayoutParams(0, ui.dp(48), 1));
        // Keeps play centred opposite the speed button.
        controls.addView(new View(ui), new LinearLayout.LayoutParams(0, 1, 1));
        player.addView(controls, new LinearLayout.LayoutParams(-1, ui.dp(68)));
        sync = ui.text("", 11, MainActivity.MUTED); sync.setGravity(Gravity.CENTER); sync.setSingleLine(true); sync.setEllipsize(TextUtils.TruncateAt.END);
        player.addView(sync, new LinearLayout.LayoutParams(-1, -2));
        root.addView(player, new LinearLayout.LayoutParams(-1, -2));

        // Dragging the text is reading ahead or back: stop following until asked.
        final int slop = ViewConfiguration.get(ui).getScaledTouchSlop();
        scroll.setOnTouchListener((view, event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) { downX = event.getX(); downY = event.getY(); }
            else if (event.getActionMasked() == MotionEvent.ACTION_MOVE && following && Math.hypot(event.getX() - downX, event.getY() - downY) > slop) setFollowing(false);
            return false;
        });
        body.setOnTouchListener((view, event) -> { touchX = event.getX(); touchY = event.getY(); return false; });
        body.setOnClickListener(view -> seekTo(body.getOffsetForPosition(touchX, touchY)));

        dialog.setContentView(frame);
        Window window = dialog.getWindow();
        window.setStatusBarColor(MainActivity.BG); window.setNavigationBarColor(Color.WHITE);
        window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        dialog.setOnDismissListener(d -> handler.removeCallbacks(tick));
        applySize();
    }

    private View divider() { View line = new View(ui); line.setBackgroundColor(0xffe8e9ee); line.setLayoutParams(new LinearLayout.LayoutParams(-1, ui.dp(1))); return line; }
    private PlaybackService player() { PlaybackService p = PlaybackService.current; return p != null && audioId.equals(p.audioId) ? p : null; }

    void show() {
        dialog.show(); handler.post(tick); load(); syncTextSize(ui, this::applySize);
    }

    private void load() {
        final String server = ui.base;
        ui.io.execute(() -> {
            try {
                JSONObject data = new JSONObject(Api.request(server, "/api/articles/" + articleId + "/read-along?version=" + audioId, null));
                ui.runOnUiThread(() -> { if (dialog.isShowing()) render(data); });
            } catch (Exception error) {
                // Older server or missing timing: still show the text, just without following.
                String message = error instanceof Api.HttpError && ((Api.HttpError) error).code == 404
                    ? "Read-along timing is not available for this audio. Showing the listening version without highlighting."
                    : "Could not load the read-along text. " + error.getMessage();
                try {
                    JSONObject article = new JSONObject(Api.request(server, "/api/articles/" + articleId, null));
                    ui.runOnUiThread(() -> { if (!dialog.isShowing()) return; note.setText(message); setMeta(article.optString("source"), article.optDouble("duration")); body.setText(Markdown.render(article.optString("script"), ui.headingFont, ui.dp(16))); follow.setEnabled(false); follow.setAlpha(.35f); });
                } catch (Exception ignored) { ui.runOnUiThread(() -> { if (dialog.isShowing()) note.setText(message); }); }
            }
        });
        ui.io.execute(() -> {
            try {
                JSONObject article = new JSONObject(Api.request(server, "/api/articles/" + articleId, null));
                ui.runOnUiThread(() -> { if (dialog.isShowing()) setMeta(article.optString("source"), article.optDouble("duration")); });
            } catch (Exception ignored) {}
        });
    }
    private void setMeta(String source, double duration) {
        meta.setText(source + (duration > 0 ? "  ·  " + Math.max(1, Math.round(duration / 60)) + " min" : ""));
    }

    private void render(JSONObject data) {
        SpannableStringBuilder text = new SpannableStringBuilder();
        sentences.clear();
        JSONArray blocks = data.optJSONArray("blocks");
        for (int b = 0; blocks != null && b < blocks.length(); b++) {
            JSONObject block = blocks.optJSONObject(b); if (block == null) continue;
            JSONArray items = block.optJSONArray("sentences"); if (items == null || items.length() == 0) continue;
            Markdown.gap(text);
            int blockStart = text.length();
            for (int s = 0; s < items.length(); s++) {
                JSONObject sentence = items.optJSONObject(s); if (sentence == null) continue;
                int start = text.length(); text.append(sentence.optString("text"));
                int end = text.length(); while (end > start && Character.isWhitespace(text.charAt(end - 1))) end--;
                sentences.add(new int[]{(int) Math.round(sentence.optDouble("start") * 1000), start, end});
            }
            int level = block.optInt("heading", 0);
            if (level > 0) Markdown.heading(text, blockStart, level + 1, ui.headingFont);
        }
        note.setVisibility(View.GONE);
        body.setText(text, TextView.BufferType.SPANNABLE);
        active = -1; first = true; update();
    }

    private void update() {
        PlaybackService p = player();
        boolean playing = p != null && (p.playing() || p.playRequested());
        toggle.setImageDrawable(new Glyph(playing ? "pause" : "play", Color.WHITE)); toggle.setContentDescription(playing ? "Pause" : "Play");
        toggle.setEnabled(p != null); toggle.setAlpha(p != null ? 1f : .4f);
        seek.setEnabled(p != null && p.canSeek()); speed.setEnabled(p != null);
        if (p != null) {
            if (!seeking) { seek.setMax(Math.max(1, p.duration())); seek.setProgress(p.position()); elapsed.setText(MainActivity.clock(p.position())); }
            total.setText(MainActivity.clock(p.duration()));
            String speedLabel = java.text.NumberFormat.getNumberInstance().format(p.speed) + "×";
            speed.setText(speedLabel); speed.setContentDescription("Playback speed: " + speedLabel);
            sync.setText(p.error.isEmpty() ? p.syncStatus : p.error); sync.setTextColor(p.error.isEmpty() ? MainActivity.MUTED : MainActivity.RED);
            int index = p.chapterIndex();
            chapters.setVisibility(index < 0 ? View.GONE : View.VISIBLE);
            if (index >= 0) {
                chapter.setText((index + 1) + "/" + p.chapterCount() + "  ·  " + p.chapter(index).title);
                chapter.setContentDescription("Choose chapter. Chapter " + (index + 1) + " of " + p.chapterCount() + ". " + p.chapter(index).title);
                boolean restart = p.position() > p.chapter(index).startMs + 3000L;
                chapterPrevious.setEnabled(p.canSeek() && (index > 0 || restart)); chapterPrevious.setAlpha(chapterPrevious.isEnabled() ? 1f : .35f);
                chapterPrevious.setContentDescription(restart ? "Restart chapter" : "Previous chapter");
                chapterNext.setEnabled(p.canSeek() && index + 1 < p.chapterCount()); chapterNext.setAlpha(chapterNext.isEnabled() ? 1f : .35f);
            }
        } else {
            sync.setText(PlaybackService.current == null ? "Playback stopped" : "Another episode is playing"); sync.setTextColor(MainActivity.MUTED);
            chapters.setVisibility(View.GONE);
        }
        if (sentences.isEmpty() || p == null) return;
        int position = p.position(), low = 0, high = sentences.size() - 1;
        while (low < high) { int middle = (low + high + 1) >>> 1; if (sentences.get(middle)[0] <= position + 50) low = middle; else high = middle - 1; }
        boolean changed = low != active;
        if (changed) {
            active = low;
            Spannable text = (Spannable) body.getText();
            int[] sentence = sentences.get(active);
            text.removeSpan(highlight); text.removeSpan(past);
            if (sentence[1] > 0) text.setSpan(past, 0, sentence[1], Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            text.setSpan(highlight, sentence[1], sentence[2], Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        if (following && (changed || first)) body.post(() -> scrollToActive(!first));
    }

    /** Keep the sentence in the upper part of the screen; only move once it leaves that zone. */
    private void scrollToActive(boolean smooth) {
        Layout layout = body.getLayout();
        if (layout == null || active < 0 || active >= sentences.size()) return;
        int[] sentence = sentences.get(active);
        int top = body.getTop() + body.getPaddingTop() + layout.getLineTop(layout.getLineForOffset(sentence[1]));
        int bottom = body.getTop() + body.getPaddingTop() + layout.getLineBottom(layout.getLineForOffset(sentence[2]));
        int view = scroll.getScrollY(), height = scroll.getHeight();
        first = false;
        if (top >= view + height * .12f && bottom <= view + height * .62f) return;
        int target = Math.max(0, top - (int) (height * .28f));
        if (smooth) scroll.smoothScrollTo(0, target); else scroll.scrollTo(0, target);
    }

    private void setFollowing(boolean value) {
        following = value;
        follow.setImageDrawable(new Glyph(value ? "locate" : "locateoff", MainActivity.RED));
        follow.setContentDescription(value ? "Auto-scroll is on" : "Auto-scroll is off"); follow.setTooltipText(follow.getContentDescription());
        resume.setVisibility(value || sentences.isEmpty() ? View.GONE : View.VISIBLE);
    }
    private void backToCurrent() { setFollowing(true); scrollToActive(true); }

    private void seekTo(int offset) {
        PlaybackService p = player();
        if (p == null || sentences.isEmpty() || !p.canSeek()) return;
        for (int i = sentences.size() - 1; i >= 0; i--) {
            if (sentences.get(i)[1] <= offset) { p.seek(sentences.get(i)[0] + 10); setFollowing(true); return; }
        }
    }

    private void resize(int step) {
        int index = Math.max(0, Math.min(SIZES.length - 1, sizeIndex(ui) + step));
        saveTextSize(ui, SIZES[index]); applySize();
    }
    private void applySize() {
        int index = sizeIndex(ui);
        body.setTextSize(SIZE_SP[index]);
        smaller.setEnabled(index > 0); smaller.setAlpha(index > 0 ? 1f : .35f);
        larger.setEnabled(index < SIZES.length - 1); larger.setAlpha(index < SIZES.length - 1 ? 1f : .35f);
        if (following) body.post(() -> scrollToActive(false));
    }

    // Text size is a server setting (READER_TEXT_SIZE / web app), cached on the device for offline starts.
    static int sizeIndex(Context context) {
        String value = context.getSharedPreferences("redread", 0).getString("readerTextSize", "medium");
        for (int i = 0; i < SIZES.length; i++) if (SIZES[i].equals(value)) return i;
        return 1;
    }
    static int textSizeSp(Context context) { return SIZE_SP[sizeIndex(context)]; }
    static void syncTextSize(MainActivity ui, Runnable changed) {
        final String server = ui.base;
        ui.io.execute(() -> {
            try {
                String value = new JSONObject(Api.request(server, "/api/settings", null)).optString("readerTextSize", "");
                if (java.util.Arrays.asList(SIZES).contains(value) && !value.equals(SIZES[sizeIndex(ui)])) {
                    ui.getSharedPreferences("redread", 0).edit().putString("readerTextSize", value).apply();
                    ui.runOnUiThread(changed);
                }
            } catch (Exception ignored) {}
        });
    }
    static void saveTextSize(MainActivity ui, String value) {
        ui.getSharedPreferences("redread", 0).edit().putString("readerTextSize", value).apply();
        final String server = ui.base;
        ui.io.execute(() -> {
            try { JSONObject body = new JSONObject(); body.put("readerTextSize", value); Api.request(server, "/api/settings", body); }
            catch (Exception ignored) {} // Kept locally; the server keeps its own value until the next change.
        });
    }
}
