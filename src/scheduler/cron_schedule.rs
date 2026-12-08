use anyhow::{bail, Context, Result};
use cron::Schedule;

const WEEKDAYS: [&str; 7] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

pub(super) fn parse_cron_schedule(expr: &str) -> Result<Schedule> {
    let mut fields: Vec<_> = expr.split_whitespace().collect();
    match fields.len() {
        1 if fields[0].starts_with('@') => return Ok(expr.parse()?),
        5 => fields.insert(0, "0"),
        6 | 7 => {}
        _ => bail!("Invalid cron expression: {expr}"),
    }

    let weekdays = normalize_weekdays(fields[5])
        .with_context(|| format!("Invalid cron weekday field: {}", fields[5]))?;
    fields[5] = &weekdays;
    Ok(fields.join(" ").parse()?)
}

fn normalize_weekdays(field: &str) -> Option<String> {
    let mut included = [false; WEEKDAYS.len()];
    let sunday_alias = WEEKDAYS.len();

    for part in field.split(',') {
        let (base, step) = match part.split_once('/') {
            Some((base, step)) => (base, Some(ordinal(step)? as usize)),
            None => (part, None),
        };
        let (start, end) = match base {
            "*" | "?" => (0, sunday_alias),
            _ => match base.split_once('-') {
                Some((start, end)) => (weekday_number(start)?, weekday_number(end)?),
                None => {
                    let start = weekday_number(base)?;
                    (start, if step.is_some() { sunday_alias } else { start })
                }
            },
        };
        let step = step.unwrap_or(1);
        if start > end || end > sunday_alias || step == 0 {
            return None;
        }

        if end == sunday_alias {
            included[0] = true;
        }
        for day in (start..=end).step_by(step) {
            included[day % sunday_alias] = true;
        }
    }

    if included.iter().all(|&present| present) {
        return Some("*".to_owned());
    }
    Some(
        WEEKDAYS
            .into_iter()
            .zip(included)
            .filter_map(|(name, present)| present.then_some(name))
            .collect::<Vec<_>>()
            .join(","),
    )
}

fn weekday_number(value: &str) -> Option<usize> {
    match value.to_ascii_uppercase().as_str() {
        "SUN" | "SUNDAY" => Some(0),
        "MON" | "MONDAY" => Some(1),
        "TUE" | "TUES" | "TUESDAY" => Some(2),
        "WED" | "WEDNESDAY" => Some(3),
        "THU" | "THURS" | "THURSDAY" => Some(4),
        "FRI" | "FRIDAY" => Some(5),
        "SAT" | "SATURDAY" => Some(6),
        _ => ordinal(value).map(|number| number as usize),
    }
}

fn ordinal(value: &str) -> Option<u32> {
    if !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}
