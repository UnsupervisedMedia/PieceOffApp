//! Deterministic simple-polygon triangulation shared by desktop and web.

pub fn triangulate_polygon(points: &[[f32; 2]]) -> Option<Vec<[usize; 3]>> {
    if points.len() < 3 || points.iter().flatten().any(|v| !v.is_finite()) {
        return None;
    }
    let signed_area = points
        .iter()
        .zip(points.iter().cycle().skip(1))
        .take(points.len())
        .map(|(a, b)| a[0] * b[1] - b[0] * a[1])
        .sum::<f32>();
    if signed_area.abs() < f32::EPSILON {
        return None;
    }
    let winding = signed_area.signum();
    let mut remaining = (0..points.len()).collect::<Vec<_>>();
    let mut triangles = Vec::with_capacity(points.len() - 2);
    // Every successful pass removes one vertex; a stalled pass returns None.
    while remaining.len() > 3 {
        let mut found = false;
        for index in 0..remaining.len() {
            let a = remaining[(index + remaining.len() - 1) % remaining.len()];
            let b = remaining[index];
            let c = remaining[(index + 1) % remaining.len()];
            if cross(points[a], points[b], points[c]) * winding <= 1e-5 {
                continue;
            }
            if remaining.iter().copied().any(|candidate| {
                candidate != a
                    && candidate != b
                    && candidate != c
                    && point_in_triangle(
                        points[candidate],
                        points[a],
                        points[b],
                        points[c],
                        winding,
                    )
            }) {
                continue;
            }
            triangles.push([a, b, c]);
            remaining.remove(index);
            found = true;
            break;
        }
        if !found {
            return None;
        }
    }
    if remaining.len() == 3 {
        triangles.push([remaining[0], remaining[1], remaining[2]]);
        Some(triangles)
    } else {
        None
    }
}

fn cross(a: [f32; 2], b: [f32; 2], c: [f32; 2]) -> f32 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn point_in_triangle(p: [f32; 2], a: [f32; 2], b: [f32; 2], c: [f32; 2], winding: f32) -> bool {
    cross(a, b, p) * winding >= -1e-5
        && cross(b, c, p) * winding >= -1e-5
        && cross(c, a, p) * winding >= -1e-5
}

#[cfg(test)]
mod tests {
    use super::*;

    fn total_area(points: &[[f32; 2]], triangles: &[[usize; 3]]) -> f32 {
        triangles
            .iter()
            .map(|[a, b, c]| cross(points[*a], points[*b], points[*c]).abs() / 2.0)
            .sum()
    }

    #[test]
    fn both_windings_fill_a_concave_polygon_without_crossing_the_notch() {
        let points = [[0., 0.], [4., 0.], [4., 4.], [2., 2.], [0., 4.]];
        for p in [points.to_vec(), points.into_iter().rev().collect()] {
            let t = triangulate_polygon(&p).unwrap();
            assert_eq!(t.len(), p.len() - 2);
            assert!((total_area(&p, &t) - 12.).abs() < 1e-5);
        }
    }

    #[test]
    fn refuses_degenerate_or_nonfinite_geometry() {
        assert!(triangulate_polygon(&[]).is_none());
        assert!(triangulate_polygon(&[[0., 0.], [1., 0.], [2., 0.]]).is_none());
        assert!(triangulate_polygon(&[[0., 0.], [f32::NAN, 1.], [1., 0.]]).is_none());
    }
}
