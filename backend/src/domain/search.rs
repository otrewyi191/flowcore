use super::{Error, Node, Result};

#[derive(Debug, PartialEq)]
pub enum Term {
    Match(String, bool),
    Like(String, bool),
    Filter(Filter, bool),
}

#[derive(Debug, PartialEq)]
pub enum Filter {
    Tag(String),
    Kind(String),
    Completed,
    Inbox,
    Template,
    Board,
    Note,
    File,
    Date,
    Repeat,
    Range(String, String),
}

fn day(value: &str) -> bool {
    value.len() == 10
        && value.bytes().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
}

impl Filter {
    fn parse(word: &str) -> Option<Self> {
        let word = word.to_ascii_lowercase();
        Some(match word.as_str() {
            "is:inbox" => Self::Inbox,
            "is:completed" => Self::Completed,
            "is:template" => Self::Template,
            "is:board" => Self::Board,
            "is:todo" | "is:heading" | "is:heading2" | "is:heading3" | "is:code" | "is:number"
            | "is:ai" | "is:quote" | "is:paragraph" | "is:divider" | "is:bullet" => {
                Self::Kind(word[3..].to_owned())
            }
            "has:note" => Self::Note,
            "has:file" => Self::File,
            "has:date" => Self::Date,
            "has:repeat" => Self::Repeat,
            _ => {
                let range = word.strip_prefix("date:")?;
                let (from, to) = range.split_once("..").unwrap_or((range, range));
                if (!from.is_empty() && !day(from))
                    || (!to.is_empty() && !day(to))
                    || (from.is_empty() && to.is_empty())
                {
                    return None;
                }
                Self::Range(from.into(), to.into())
            }
        })
    }

    pub fn matches(&self, n: &Node) -> bool {
        match self {
            Self::Tag(tag) => contains_tag(&n.content, tag) || contains_tag(&n.note, tag),
            Self::Inbox => n.inbox,
            Self::Completed => n.is_completed,
            Self::Template => n.meta.template,
            Self::Board => n.layout == "board",
            Self::Kind(kind) => {
                n.meta.kind == *kind
                    || (kind == "heading"
                        && matches!(n.meta.kind.as_str(), "heading2" | "heading3"))
            }
            Self::Note => !n.note.trim().is_empty(),
            Self::File => n.attachment_count > 0,
            Self::Date => !n.meta.date.is_empty(),
            Self::Repeat => !n.meta.repeat.is_empty(),
            Self::Range(from, to) => {
                !n.meta.date.is_empty()
                    && n.meta.date >= *from
                    && (to.is_empty() || n.meta.date <= *to)
            }
        }
    }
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
    while let Some(mut first) = chars.next() {
        if first.is_whitespace() {
            continue;
        }
        if terms.len() >= 64 {
            return Err(Error::Invalid("搜索条件过多"));
        }
        let exclude = first == '-' && chars.peek().is_some_and(|c| !c.is_whitespace());
        if exclude {
            first = chars.next().unwrap();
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
        if !quoted && let Some(filter) = Filter::parse(&word) {
            terms.push(Term::Filter(filter, exclude));
            continue;
        }
        // Use the normal FTS/LIKE route for candidates, then disambiguate
        // complete tags and mentions from longer tokens with the same prefix.
        if !quoted
            && word.starts_with(['#', '@'])
            && word.len() > 1
            && word[1..].chars().all(tag_char)
        {
            terms.push(Term::Filter(Filter::Tag(word.to_lowercase()), exclude));
            // Excluding #项目 must still return #项目组.
            if exclude {
                continue;
            }
        }
        terms.push(match word.as_str() {
            _ if word.chars().count() >= 3 => {
                Term::Match(format!("\"{}\"", word.replace('"', "\"\"")), exclude)
            }
            _ => Term::Like(
                format!(
                    "%{}%",
                    word.replace('\\', "\\\\")
                        .replace('%', "\\%")
                        .replace('_', "\\_")
                ),
                exclude,
            ),
        });
    }
    Ok(terms)
}

#[test]
fn routes_unicode_and_quotes() {
    use Term::{Like, Match};
    assert_eq!(
        parse(" 中文 搜索词 a\"b \"%_\" \"短 语\" -is:completed").unwrap(),
        vec![
            Like("%中文%".into(), false),
            Match("\"搜索词\"".into(), false),
            Match("\"a\"\"b\"".into(), false),
            Like("%\\%\\_%".into(), false),
            Match("\"短 语\"".into(), false),
            Term::Filter(Filter::Completed, true)
        ]
    );
}
