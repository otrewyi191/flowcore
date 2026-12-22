use super::{Error, Result};

#[derive(Debug, PartialEq)]
pub enum Term {
    Match(String),
    Like(String),
    Tag(String),
    Completed(bool),
}

fn tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-')
}

pub fn contains_tag(text: &str, tag: &str) -> bool {
    let text = text.to_lowercase();
    text.match_indices(tag)
        .any(|(at, _)| !text[at + tag.len()..].starts_with(tag_char))
}

pub fn parse(query: &str) -> Result<Vec<Term>> {
    if query.contains('\0') || query.len() > 4096 {
        return Err(Error::Invalid("无效的搜索内容"));
    }
    let mut chars = query.chars().peekable();
    let mut terms = Vec::new();
    while let Some(first) = chars.next() {
        if first.is_whitespace() {
            continue;
        }
        let quoted = first == '"';
        let mut word = String::new();
        if quoted {
            while let Some(c) = chars.next() {
                if c == '"' && chars.next_if_eq(&'"').is_none() {
                    break;
                }
                word.push(c);
            }
        } else {
            word.push(first);
            while let Some(c) = chars.next_if(|c| !c.is_whitespace()) {
                word.push(c);
            }
        }
        if word.is_empty() {
            continue;
        }
        // Use the normal FTS/LIKE route for candidates, then disambiguate
        // complete tags and mentions from longer tokens with the same prefix.
        if !quoted
            && word.starts_with(['#', '@'])
            && word.len() > 1
            && word[1..].chars().all(tag_char)
        {
            terms.push(Term::Tag(word.to_lowercase()));
        }
        terms.push(match word.as_str() {
            "is:completed" if !quoted => Term::Completed(true),
            "-is:completed" if !quoted => Term::Completed(false),
            _ if word.chars().count() >= 3 => {
                Term::Match(format!("\"{}\"", word.replace('"', "\"\"")))
            }
            _ => Term::Like(format!(
                "%{}%",
                word.replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            )),
        });
        if terms.len() > 64 {
            return Err(Error::Invalid("搜索条件过多"));
        }
    }
    Ok(terms)
}

#[test]
fn routes_unicode_and_quotes() {
    use Term::*;
    assert_eq!(
        parse(" 中文 搜索词 a\"b \"%_\" \"短 语\" -is:completed").unwrap(),
        vec![
            Like("%中文%".into()),
            Match("\"搜索词\"".into()),
            Match("\"a\"\"b\"".into()),
            Like("%\\%\\_%".into()),
            Match("\"短 语\"".into()),
            Completed(false)
        ]
    );
}
