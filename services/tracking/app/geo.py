from math import asin, cos, radians, sin, sqrt

ROAD_FACTOR = 1.3  # roads are longer than a straight line
AVG_KMH = 25.0  # city traffic
SERVICE_MIN = 5.0  # time spent at each door


def straight_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lng1, lat2, lng2 = map(radians, (*a, *b))
    h = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lng2 - lng1) / 2) ** 2
    return 2 * 6371 * asin(sqrt(h))


def road_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    return straight_km(a, b) * ROAD_FACTOR


def drive_min(km: float) -> float:
    return km / AVG_KMH * 60
