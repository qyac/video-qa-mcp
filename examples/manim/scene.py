# 999% comment ignored
class DemoScene:
    def construct(self):
        title = Text("3.2x speedup", font_size=48, buff=0.5)
        eq = MathTex(r"99.9% accuracy")
        self.voiceover(text="Achieved 99.9% accuracy at 3.2x speed.")
