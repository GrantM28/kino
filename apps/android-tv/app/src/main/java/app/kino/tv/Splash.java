package app.kino.tv;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.AccelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The launch animation, played over Kino while it loads.
 *
 * The yellow Kino logo slides in, the letters of KINO tumble in one by one,
 * and once Kino has loaded behind it the logo pops and grows until it fills
 * the screen, then fades away to reveal the main screen.
 */
final class Splash extends FrameLayout {
    /**
     * The intro plays in full, and the finished logo holds for a moment, before
     * it opens out, even when Kino is already there. The last letter lands at
     * about 2.3 s.
     */
    private static final long INTRO_MS = 3000;
    /** If Kino takes longer than this, the splash gets out of the way anyway. */
    private static final long LONGEST_MS = 12000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final FrameLayout logo;
    private final View play;
    private final TextView[] letters = new TextView[4];
    private final boolean motion;
    private boolean introDone;
    private boolean ready;
    private boolean leaving;
    private Runnable done;

    Splash(Context context) {
        super(context);
        setBackgroundColor(context.getColor(R.color.background));
        setClickable(true);
        // The system's "remove animations" setting skips straight to the end.
        motion = Settings.Global.getFloat(context.getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f;

        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);

        int size = dp(150);
        logo = new FrameLayout(context);
        logo.setBackgroundColor(context.getColor(R.color.accent));
        play = new PlayMark(context);
        logo.addView(play, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        row.addView(logo, new LinearLayout.LayoutParams(size, size));

        LinearLayout word = new LinearLayout(context);
        word.setOrientation(LinearLayout.HORIZONTAL);
        word.setClipChildren(false);
        String text = "KINO";
        for (int index = 0; index < text.length(); index++) {
            TextView letter = new TextView(context);
            letter.setText(String.valueOf(text.charAt(index)));
            letter.setTextColor(context.getColor(R.color.text));
            letter.setTextSize(TypedValue.COMPLEX_UNIT_PX, size * 0.78f);
            letter.setTypeface(Typeface.create("sans-serif-black", Typeface.BOLD));
            letter.setIncludeFontPadding(false);
            letters[index] = letter;
            word.addView(letter);
        }
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.leftMargin = dp(40);
        row.addView(word, gap);
        row.setClipChildren(false);
        setClipChildren(false);

        addView(row, new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
    }

    /** Starts the animation; `whenDone` runs once the splash has gone. */
    void play(Runnable whenDone) {
        done = whenDone;
        if (!motion) {
            introDone = true;
            return;
        }
        // Hidden until each part arrives.
        logo.setAlpha(0f);
        for (TextView letter : letters) letter.setAlpha(0f);
        post(() -> {
            // 1. The logo slides in from the left edge.
            float offscreen = -(logo.getLeft() + logo.getWidth() + getWidth() * 0.1f);
            logo.setTranslationX(offscreen);
            logo.setAlpha(1f);
            logo.animate().translationX(0f).setDuration(1000).setInterpolator(new OvershootInterpolator(1.0f)).start();

            // 2. The letters tumble in, one after another.
            for (int index = 0; index < letters.length; index++) {
                TextView letter = letters[index];
                letter.setTranslationY(-dp(170));
                letter.setRotation(-220f);
                letter.animate().alpha(1f).translationY(0f).rotation(0f)
                        .setStartDelay(800 + index * 220L).setDuration(800)
                        .setInterpolator(new OvershootInterpolator(1.6f)).start();
            }
        });
        main.postDelayed(() -> {
            introDone = true;
            maybeLeave();
        }, INTRO_MS);
        main.postDelayed(this::ready, LONGEST_MS);
    }

    /** Kino (or the setup screen) is ready underneath. */
    void ready() {
        ready = true;
        maybeLeave();
    }

    private void maybeLeave() {
        if (!introDone || !ready || leaving) return;
        leaving = true;
        if (!motion) {
            remove();
            return;
        }
        // 3. The letters and the play mark get out of the way…
        for (TextView letter : letters) letter.animate().alpha(0f).translationX(dp(30)).setStartDelay(0).setDuration(300).start();
        play.animate().alpha(0f).setDuration(280).start();

        // …the logo pops, then grows from where it is until it covers the whole screen…
        float centerX = logo.getX() + ((View) logo.getParent()).getX() + logo.getWidth() / 2f;
        float centerY = logo.getY() + ((View) logo.getParent()).getY() + logo.getHeight() / 2f;
        float reach = Math.max(Math.max(centerX, getWidth() - centerX), Math.max(centerY, getHeight() - centerY));
        float cover = (reach * 2.3f) / logo.getWidth();
        logo.animate().scaleX(0.86f).scaleY(0.86f).setDuration(220).setInterpolator(new DecelerateInterpolator())
                .setListener(new AnimatorListenerAdapter() {
                    @Override
                    public void onAnimationEnd(Animator animation) {
                        logo.animate().setListener(null);
                        logo.animate().scaleX(cover).scaleY(cover).setDuration(900).setInterpolator(new AccelerateInterpolator(1.7f))
                                .withEndAction(() -> {
                                    // …and the yellow screen fades into Kino.
                                    setBackgroundColor(getContext().getColor(R.color.accent));
                                    animate().alpha(0f).setDuration(500).setInterpolator(new DecelerateInterpolator()).withEndAction(Splash.this::remove).start();
                                }).start();
                    }
                }).start();
    }

    private void remove() {
        main.removeCallbacksAndMessages(null);
        if (getParent() instanceof ViewGroup) ((ViewGroup) getParent()).removeView(this);
        if (done != null) done.run();
        done = null;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    /** The dark play triangle on the logo, as in Kino's icon. */
    private static final class PlayMark extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        PlayMark(Context context) {
            super(context);
            paint.setColor(0xff0d0f14);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            path.reset();
            path.moveTo(w * 0.375f, h * 0.28f);
            path.lineTo(w * 0.375f, h * 0.72f);
            path.lineTo(w * 0.72f, h * 0.5f);
            path.close();
            canvas.drawPath(path, paint);
        }
    }
}
