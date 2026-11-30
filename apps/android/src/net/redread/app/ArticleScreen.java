package net.redread.app;

import android.app.Dialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.text.TextUtils;
import android.view.*;
import android.widget.*;
import org.json.*;

/**
 * Article details: title, key facts, one clear primary action, and the
 * original text or listening version as readable, styled text.
 */
final class ArticleScreen {
    private final MainActivity ui;
    private final Dialog dialog;
    private final LinearLayout actions;
    private final TextView status, source, name, facts, body, original, script, feedback;
    private JSONObject article;
    private boolean showScript, polling;

    ArticleScreen(MainActivity ui, JSONObject card) {
        this.ui = ui; this.article = card;
        dialog = new Dialog(ui, android.R.style.Theme_Material_Light_NoActionBar);
        LinearLayout root = ui.column(); root.setBackgroundColor(Color.WHITE);
        root.setOnApplyWindowInsetsListener((view, insets) -> { view.setPadding(0, insets.getSystemWindowInsetTop(), 0, insets.getSystemWindowInsetBottom()); return insets.consumeSystemWindowInsets(); });

        LinearLayout toolbar = ui.row(); toolbar.setPadding(ui.dp(4), 0, ui.dp(8), 0);
        toolbar.addView(ui.icon("left", "Close article", dialog::dismiss));
        status = ui.text("", 12, MainActivity.INK); status.setPadding(ui.dp(10), ui.dp(4), ui.dp(10), ui.dp(4));
        LinearLayout.LayoutParams statusLayout = new LinearLayout.LayoutParams(-2, -2); statusLayout.setMarginStart(ui.dp(4)); toolbar.addView(status, statusLayout);
        source = ui.text("", 12, MainActivity.MUTED); source.setSingleLine(true); source.setEllipsize(TextUtils.TruncateAt.END); source.setPadding(ui.dp(10), 0, 0, 0);
        toolbar.addView(source, new LinearLayout.LayoutParams(0, -2, 1));
        String url = card.optString("url");
        if (!url.isEmpty()) toolbar.addView(ui.icon("external", "Open original page", () -> {
            try { ui.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {}
        }));
        root.addView(toolbar, new LinearLayout.LayoutParams(-1, ui.dp(56)));
        View line = new View(ui); line.setBackgroundColor(0xffe8e9ee); root.addView(line, new LinearLayout.LayoutParams(-1, ui.dp(1)));

        ScrollView scroll = new ScrollView(ui);
        LinearLayout content = ui.column(); content.setPadding(ui.dp(22), ui.dp(22), ui.dp(22), ui.dp(48));
        name = ui.text("", 26, MainActivity.INK); ui.bold(name); name.setLineSpacing(0, 1.1f); content.addView(name);
        facts = ui.text("", 13, MainActivity.MUTED); facts.setPadding(0, ui.dp(8), 0, 0); content.addView(facts);
        actions = ui.row(); actions.setPadding(0, ui.dp(20), 0, ui.dp(4)); content.addView(actions, new LinearLayout.LayoutParams(-1, -2));
        feedback = ui.text("", 13, MainActivity.RED); feedback.setVisibility(View.GONE); content.addView(feedback);

        LinearLayout tabs = ui.row(); tabs.setPadding(0, ui.dp(18), 0, 0);
        original = tab("Original", false); script = tab("Listening version", true);
        tabs.addView(original); tabs.addView(script); content.addView(tabs);
        View tabLine = new View(ui); tabLine.setBackgroundColor(0xffe8e9ee); content.addView(tabLine, new LinearLayout.LayoutParams(-1, ui.dp(1)));

        body = new TextView(ui); body.setTypeface(ui.bodyFont); body.setTextColor(MainActivity.INK); body.setLineSpacing(0, 1.45f);
        body.setTextIsSelectable(true); body.setPadding(0, ui.dp(20), 0, 0);
        content.addView(body, new LinearLayout.LayoutParams(-1, -2));
        scroll.addView(content); root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));

        dialog.setContentView(root);
        Window window = dialog.getWindow();
        window.setStatusBarColor(Color.WHITE); window.setNavigationBarColor(Color.WHITE);
        window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        render();
    }

    private TextView tab(String label, boolean listening) {
        TextView view = ui.text(label, 14, MainActivity.MUTED); view.setTypeface(ui.headingFont);
        view.setGravity(Gravity.CENTER_VERTICAL); view.setPadding(0, ui.dp(12), 0, ui.dp(10)); view.setMinHeight(ui.dp(48));
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-2, -2); layout.setMarginEnd(ui.dp(24)); view.setLayoutParams(layout);
        view.setOnClickListener(v -> { showScript = listening; renderText(); });
        return view;
    }

    void show() { dialog.show(); load(); ReadAlongScreen.syncTextSize(ui, this::renderText); }

    private void load() {
        final String server = ui.base, id = article.optString("id");
        ui.io.execute(() -> {
            try {
                JSONObject full = new JSONObject(Api.request(server, "/api/articles/" + id, null));
                ui.runOnUiThread(() -> { if (dialog.isShowing()) { article = full; render(); } });
            } catch (Exception error) {
                ui.runOnUiThread(() -> { if (dialog.isShowing()) { feedback.setText(error.getMessage()); feedback.setVisibility(View.VISIBLE); } });
            }
        });
    }

    private static String label(String state) {
        switch (state) {
            case "ready": return "Ready"; case "draft": return "Draft"; case "queued": return "Queued"; case "preparing": return "Preparing text";
            case "speaking": return "Creating audio"; case "cancelling": return "Stopping"; case "cancelled": return "Cancelled"; case "failed": return "Failed";
            default: return state;
        }
    }

    private void render() {
        String state = article.optString("status");
        boolean ready = state.equals("ready"), busy = state.matches("queued|preparing|speaking|cancelling");
        status.setText(label(state));
        GradientDrawable chip = new GradientDrawable(); chip.setCornerRadius(ui.dp(12));
        chip.setColor(ready ? 0xffe6f3ec : state.equals("failed") ? 0xfffdecee : busy ? 0xfffff6e5 : 0xfff1eff4);
        status.setTextColor(ready ? 0xff2f7a5f : state.equals("failed") ? 0xffb93a46 : busy ? 0xff9a7432 : 0xff6b6478); status.setBackground(chip);
        source.setText(article.optString("source"));
        name.setText(article.optString("title"));

        StringBuilder facts = new StringBuilder();
        double duration = article.optDouble("duration", 0);
        String original = article.optString("original", "");
        int words = original.isEmpty() ? article.optInt("wordCount", 0) : original.trim().split("\\s+").length;
        if (duration > 0) facts.append(Math.max(1, Math.round(duration / 60))).append(" min listening");
        else if (words > 0) facts.append("approx. ").append(Math.max(1, Math.round(words / 150.0))).append(" min");
        if (words > 0) facts.append("  ·  ").append(java.text.NumberFormat.getIntegerInstance().format(words)).append(" words");
        String language = article.optString("language");
        if (!language.isEmpty()) facts.append("  ·  ").append(language.toUpperCase(java.util.Locale.ROOT));
        this.facts.setText(facts);

        actions.removeAllViews();
        if (ready) {
            actions.addView(primary("Listen & read along", "play", () -> {
                ui.listen(article);
                new ReadAlongScreen(ui, article.optString("id"), article.optString("audioId"), article.optString("title")).show();
            }), new LinearLayout.LayoutParams(0, ui.dp(52), 1));
        } else if (busy) {
            TextView progress = ui.text(article.optString("progress", label(state)), 14, 0xff9a7432);
            actions.addView(progress, new LinearLayout.LayoutParams(0, -2, 1));
            // Follow processing until it finishes.
            if (!polling) { polling = true; actions.postDelayed(() -> { polling = false; if (dialog.isShowing()) load(); }, 3000); }
        } else {
            actions.addView(primary(state.equals("failed") ? "Try again" : "Create listening version", "refresh", () -> {
                feedback.setVisibility(View.GONE);
                ui.process(article, this::load);
            }), new LinearLayout.LayoutParams(0, ui.dp(52), 1));
        }
        if (state.equals("failed") && !article.optString("error").isEmpty()) { feedback.setText(article.optString("error")); feedback.setVisibility(View.VISIBLE); }
        if (!article.has("original")) { body.setText("Loading…"); return; }
        renderText();
    }

    private Button primary(String label, String glyph, Runnable action) {
        Button button = ui.button(label, action); button.setTextColor(Color.WHITE); button.setTypeface(ui.headingFont); button.setTextSize(15);
        GradientDrawable fill = new GradientDrawable(); fill.setColor(MainActivity.RED); fill.setCornerRadius(ui.dp(12)); button.setBackground(fill);
        Glyph icon = new Glyph(glyph, Color.WHITE); icon.setBounds(0, 0, ui.dp(18), ui.dp(18));
        button.setCompoundDrawablesRelative(icon, null, null, null); button.setCompoundDrawablePadding(ui.dp(10));
        button.setPadding(ui.dp(20), 0, ui.dp(20), 0); button.setGravity(Gravity.CENTER);
        return button;
    }

    private void renderText() {
        for (TextView tab : new TextView[]{original, script}) {
            boolean selected = (tab == script) == showScript;
            tab.setTextColor(selected ? MainActivity.RED : MainActivity.MUTED);
            GradientDrawable underline = new GradientDrawable(); underline.setColor(MainActivity.RED);
            android.graphics.drawable.LayerDrawable bar = new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[]{underline});
            bar.setLayerGravity(0, Gravity.BOTTOM | Gravity.FILL_HORIZONTAL); bar.setLayerHeight(0, ui.dp(2));
            tab.setBackground(selected ? bar : null);
        }
        body.setTextSize(ReadAlongScreen.textSizeSp(ui) - 1);
        if (!article.has("original")) return;
        String text = showScript ? article.optString("script") : article.optString("original");
        if (showScript && text.trim().isEmpty()) { body.setText("No listening version yet."); body.setTextColor(MainActivity.MUTED); return; }
        body.setTextColor(MainActivity.INK);
        body.setText(Markdown.render(text, ui.headingFont, ui.dp(16)));
    }
}
