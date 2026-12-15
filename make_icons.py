"""Иконки PWA с тем же знаком оригами, что и в шапке."""
from PIL import Image, ImageDraw


def make_icon(size, path, maskable=False):
    # Рисуем крупнее для сглаживания диагоналей при уменьшении.
    side = size * 4
    image = Image.new("RGBA", (side, side))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle(
        (0, 0, side - 1, side - 1),
        radius=0 if maskable else int(side * 0.22),
        fill="#f5f4fb",
    )
    unit = side / (64 if maskable else 54)

    def facet(color, points):
        draw.polygon(
            [(side / 2 + (x - 21) * unit, side / 2 + (y - 20) * unit)
             for x, y in points],
            fill=color,
        )

    facet("#6950c4", [(1, 8), (18, 15), (38, 2), (30, 28), (18, 39), (14, 24)])
    facet("#aca1de", [(1, 8), (14, 24), (38, 2), (18, 15)])
    facet("#ffcead", [(17, 23), (38, 2), (25, 21), (41, 20), (30, 28)])
    facet("#514883", [(17, 23), (30, 28), (18, 39)])
    image.resize((size, size), Image.Resampling.LANCZOS).save(path)


if __name__ == "__main__":
    make_icon(192, "icon-192.png")
    make_icon(512, "icon-512.png")
    make_icon(512, "icon-maskable.png", maskable=True)
